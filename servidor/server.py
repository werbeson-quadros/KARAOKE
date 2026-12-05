"""
Servidor local do Karaokê.

Uso:  python servidor/server.py   (ou iniciar.bat)

  http://localhost:8000          -> o jogo (abra no PC ligado na TV/caixa de som)
  https://<ip-do-pc>:8443/mic/1  -> microfone do jogador 1 pelo celular
  https://<ip-do-pc>:8443/mic/2  -> microfone do jogador 2 pelo celular

O celular precisa de HTTPS para liberar o microfone, por isso o servidor cria um
certificado próprio (o navegador do celular mostra um aviso na 1ª vez: "Avançado" →
"Continuar").
"""
from __future__ import annotations

import asyncio
import hashlib
import io
import json
import os
import queue
import shutil
import socket
import sys
import threading
import time
import tempfile
import traceback
import uuid
import webbrowser
from pathlib import Path

from fastapi import Body, FastAPI, File, Form, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

RAIZ = Path(__file__).resolve().parent.parent
WEB = RAIZ / "web"
MUSICAS = RAIZ / "musicas"
UPLOADS = RAIZ / "uploads"
CERT = RAIZ / "certificado"
for p in (MUSICAS, UPLOADS):
    p.mkdir(exist_ok=True)

sys.path.insert(0, str(Path(__file__).resolve().parent))
from musica import normalizar  # noqa: E402  (leve: só numpy)

PORTA = int(os.environ.get("KARAOKE_PORTA", "8000"))
PORTA_CEL = int(os.environ.get("KARAOKE_PORTA_CEL", "8443"))
HTTPS_OK = False  # vira True se o certificado for criado

app = FastAPI(title="Karaokê")


@app.middleware("http")
async def sem_cache(request, call_next):
    """Sempre confere se há versão nova dos arquivos (evita celular/PC presos em script antigo)."""
    resposta = await call_next(request)
    resposta.headers["Cache-Control"] = "no-cache"
    return resposta

# =========================================================================== rede
VIRTUAIS = ("vethernet", "virtualbox", "vmware", "hyper-v", "wsl", "loopback", "docker", "bluetooth",
            "tailscale", "zerotier", "hamachi", "radmin", "vpn", "tap-", "tun", "pseudo", "teredo", "npcap")


def _ip_de_saida() -> str | None:
    """IP da placa que o Windows usa para sair para a rede (não envia nenhum pacote)."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return None
    finally:
        s.close()


def _decodificar(bruto: bytes) -> str:
    for cod in ("oem", "cp850", "utf-8"):
        try:
            return bruto.decode(cod, errors="replace")
        except LookupError:
            continue
    return ""


def _adaptadores_windows() -> dict[str, str]:
    """{ip: nome do adaptador} lido do ipconfig (funciona em português e inglês)."""
    import re
    import subprocess

    try:
        bruto = subprocess.run(["ipconfig"], capture_output=True, timeout=5).stdout
    except Exception:
        return {}
    texto = _decodificar(bruto)
    nomes, atual = {}, ""
    for linha in texto.splitlines():
        if linha and not linha[0].isspace() and linha.rstrip().endswith(":"):
            atual = linha.strip().rstrip(":")
            for prefixo in ("Wireless LAN adapter ", "Ethernet adapter ", "Adaptador de Rede sem Fio ",
                            "Adaptador Ethernet ", "Adaptador de rede sem fio ", "Adaptador desconhecido "):
                if atual.startswith(prefixo):
                    atual = atual[len(prefixo):]
        elif "IPv4" in linha:
            m = re.search(r"(\d{1,3}(?:\.\d{1,3}){3})", linha)
            if m:
                nomes[m.group(1)] = atual
    return nomes


def ips_da_rede() -> list[tuple[str, str]]:
    """Todos os IPs IPv4 da rede local deste PC, do mais provável ao menos provável: [(ip, adaptador)]."""
    nomes = _adaptadores_windows() if os.name == "nt" else {}
    candidatos = set(nomes)
    saida = _ip_de_saida()
    if saida:
        candidatos.add(saida)
    try:
        candidatos.update(i[4][0] for i in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET))
    except OSError:
        pass

    def nota(ip: str) -> int:
        n = 0
        if ip == saida:
            n += 100
        nome = nomes.get(ip, "").lower()
        if any(v in nome for v in VIRTUAIS):
            n -= 150
        if "wi-fi" in nome or "wifi" in nome or "wireless" in nome or "sem fio" in nome or nome.startswith("ethernet"):
            n += 30
        if ip.startswith("192.168."):
            n += 20
        elif ip.startswith("10."):
            n += 10
        elif ip.startswith("172.") and 16 <= int(ip.split(".")[1]) <= 31:
            n += 5
        return n

    validos = [ip for ip in candidatos if not ip.startswith(("127.", "169.254.", "0."))]
    validos.sort(key=nota, reverse=True)
    return [(ip, nomes.get(ip, "")) for ip in validos]


def ip_local() -> str:
    if os.environ.get("KARAOKE_IP"):
        return os.environ["KARAOKE_IP"]
    ips = ips_da_rede()
    return ips[0][0] if ips else "127.0.0.1"


def nome_do_wifi() -> str:
    if os.name != "nt":
        return ""
    import subprocess
    try:
        bruto = subprocess.run(["netsh", "wlan", "show", "interfaces"], capture_output=True, timeout=5).stdout
        for linha in _decodificar(bruto).splitlines():
            chave, _, valor = linha.partition(":")
            if chave.strip() == "SSID":
                return valor.strip()
    except Exception:
        pass
    return ""


def garantir_certificado(ip: str):
    """Cria (ou recria, se os IPs mudarem) um certificado autoassinado para o HTTPS da rede local.
    Vale para todos os IPs deste PC, então funciona mesmo se o celular usar um IP alternativo."""
    import datetime
    import ipaddress

    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    CERT.mkdir(exist_ok=True)
    crt, key, info = CERT / "cert.pem", CERT / "key.pem", CERT / "ip.txt"
    todos = sorted({ip, *(i for i, _ in ips_da_rede())} - {"127.0.0.1"})
    assinatura = ",".join(todos)
    if crt.exists() and key.exists() and info.exists() and info.read_text().strip() == assinatura:
        return crt, key

    chave = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    nome = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Karaoke Stage")])
    agora = datetime.datetime.now(datetime.timezone.utc)
    sans = [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    sans += [x509.IPAddress(ipaddress.ip_address(i)) for i in todos]
    cert = (x509.CertificateBuilder()
            .subject_name(nome).issuer_name(nome)
            .public_key(chave.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(agora - datetime.timedelta(days=1))
            .not_valid_after(agora + datetime.timedelta(days=800))
            .add_extension(x509.SubjectAlternativeName(sans), critical=False)
            .sign(chave, hashes.SHA256()))
    key.write_bytes(chave.private_bytes(serialization.Encoding.PEM,
                                        serialization.PrivateFormat.TraditionalOpenSSL,
                                        serialization.NoEncryption()))
    crt.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    info.write_text(assinatura)
    return crt, key


# =========================================================================== fila de trabalhos
TRABALHOS: dict[str, dict] = {}
FILA: "queue.Queue[tuple]" = queue.Queue()
TRAVA = threading.RLock()


def _atualizar(job_id: str, **campos):
    with TRAVA:
        TRABALHOS[job_id].update(campos)


def _novo_trabalho(tipo: str, musica_id: str, titulo: str, *args) -> str:
    job_id = uuid.uuid4().hex[:12]
    with TRAVA:
        TRABALHOS[job_id] = {"id": job_id, "tipo": tipo, "estado": "na_fila", "progresso": 0.0,
                             "mensagem": "Na fila…", "musica_id": musica_id, "titulo": titulo,
                             "decorrido": 0, "criado": time.time()}
    FILA.put((job_id, tipo, *args))
    return job_id


def _trabalhador():
    while True:
        job_id, tipo, *args = FILA.get()
        t = TRABALHOS[job_id]
        destino = MUSICAS / t["musica_id"]
        inicio = time.time()

        def progresso(frac: float, msg: str):
            _atualizar(job_id, progresso=round(float(frac), 3), mensagem=msg,
                       decorrido=round(time.time() - inicio))

        try:
            import processamento  # carrega apenas ao receber um trabalho
            _atualizar(job_id, estado="processando")
            if tipo == "musica":
                arquivo, titulo, artista, idioma = args
                processamento.processar(arquivo, destino, titulo, progresso, idioma, artista)
            elif tipo == "youtube":
                from youtube import baixar
                video_id, idioma = args
                with tempfile.TemporaryDirectory(prefix="youtube-", dir=UPLOADS) as temporario:
                    arquivo, titulo, artista, letra, info = baixar(
                        video_id, Path(temporario), progresso, idioma)
                    _atualizar(job_id, titulo=titulo)
                    processamento.processar(
                        arquivo, destino, titulo, lambda f, m: progresso(0.15 + 0.85 * f, m),
                        idioma, artista, letra_externa=letra, info_externa=info,
                        fonte={"tipo": "youtube", "id": video_id,
                               "url": f"https://www.youtube.com/watch?v={video_id}"})
            elif tipo == "notas":
                processamento.refazer_notas(destino, progresso)
            elif tipo == "letra":
                (idioma,) = args
                processamento.gerar_letra(destino, progresso, idioma)
            _atualizar(job_id, estado="pronto", progresso=1.0, mensagem="Pronto!")
        except Exception as e:  # noqa: BLE001
            traceback.print_exc()
            if tipo in ("musica", "youtube"):
                shutil.rmtree(destino, ignore_errors=True)
            _atualizar(job_id, estado="erro", mensagem=f"{type(e).__name__}: {e}")
        finally:
            FILA.task_done()


threading.Thread(target=_trabalhador, daemon=True).start()


# =========================================================================== biblioteca
def _pasta(musica_id: str) -> Path:
    if not musica_id.isalnum():
        raise HTTPException(400, "id inválido")
    pasta = MUSICAS / musica_id
    if not (pasta / "song.json").exists():
        raise HTTPException(404, "Música não encontrada.")
    return pasta


def _ler(pasta: Path) -> dict:
    """Lê o song.json e atualiza músicas antigas para o formato atual (sem reprocessar áudio)."""
    arq = pasta / "song.json"
    dados = json.loads(arq.read_text(encoding="utf-8"))
    if normalizar(dados):
        dados.setdefault("criado", arq.stat().st_mtime)
        arq.write_text(json.dumps(dados, ensure_ascii=False), encoding="utf-8")
    return dados


def _resumo(pasta: Path):
    try:
        d = _ler(pasta)
    except Exception:
        return None
    return {
        "id": pasta.name,
        "titulo": d.get("titulo", pasta.name),
        "artista": d.get("artista", ""),
        "duracao": d.get("duracao", 0),
        "notas": len(d.get("notas", [])),
        "frases": len(d.get("frases", [])),
        "tem_letra": bool(d.get("letra")),
        "idioma": d.get("letra_info", ""),
        "vozes_metodo": d.get("vozes_metodo", ""),
        "faixa": d.get("faixa"),
        "criado": d.get("criado", 0),
    }


def _ler_tags(caminho: Path) -> tuple[str, str]:
    try:
        from mutagen import File as ArquivoMutagen
        f = ArquivoMutagen(str(caminho), easy=True)
        if f is None:
            return "", ""
        return (f.get("title") or [""])[0].strip(), (f.get("artist") or [""])[0].strip()
    except Exception:
        return "", ""


@app.get("/api/musicas")
def listar_musicas():
    itens = [r for p in MUSICAS.iterdir() if p.is_dir() and (r := _resumo(p))]
    itens.sort(key=lambda r: r["criado"], reverse=True)
    return itens


@app.get("/api/musicas/{musica_id}")
def ler_musica(musica_id: str):
    return _ler(_pasta(musica_id))


@app.patch("/api/musicas/{musica_id}")
def editar_musica(musica_id: str, mudancas: dict = Body(...)):
    pasta = _pasta(musica_id)
    dados = _ler(pasta)
    if "titulo" in mudancas:
        dados["titulo"] = str(mudancas["titulo"]).strip()[:200] or dados["titulo"]
    if "artista" in mudancas:
        dados["artista"] = str(mudancas["artista"]).strip()[:200]
    if "vozes" in mudancas:
        vozes = mudancas["vozes"]
        if mudancas["vozes"] == "auto":
            vozes = dados.get("vozes_auto") or dados["vozes"]
        if not (isinstance(vozes, list) and len(vozes) == len(dados["frases"])
                and all(v in (0, 1, 2) for v in vozes)):
            raise HTTPException(400, "Lista de vozes inválida.")
        dados["vozes"] = vozes
    (pasta / "song.json").write_text(json.dumps(dados, ensure_ascii=False), encoding="utf-8")
    return _resumo(pasta)


@app.delete("/api/musicas/{musica_id}")
def apagar_musica(musica_id: str):
    pasta = _pasta(musica_id)
    shutil.rmtree(pasta, ignore_errors=True)
    for f in UPLOADS.glob(f"{musica_id}.*"):
        f.unlink(missing_ok=True)
    return {"ok": True}


@app.post("/api/musicas/{musica_id}/notas")
def pedir_notas(musica_id: str):
    pasta = _pasta(musica_id)
    with TRAVA:
        for jid, t in TRABALHOS.items():
            if t["musica_id"] == musica_id and t["estado"] in ("na_fila", "processando"):
                return {"trabalho": jid}
        job = _novo_trabalho("notas", musica_id, f"Notas: {_resumo(pasta)['titulo']}")
    return {"trabalho": job}


@app.post("/api/musicas/{musica_id}/letra")
def pedir_letra(musica_id: str, idioma: str = Body("", embed=True)):
    _pasta(musica_id)
    try:
        import faster_whisper  # noqa: F401
    except ImportError:
        raise HTTPException(400, "A transcrição de letra não está instalada. Rode: pip install faster-whisper")
    titulo = _resumo(MUSICAS / musica_id)["titulo"]
    with TRAVA:
        for jid, t in TRABALHOS.items():
            if t["musica_id"] == musica_id and t["estado"] in ("na_fila", "processando"):
                return {"trabalho": jid}
        job = _novo_trabalho("letra", musica_id, f"Letra: {titulo}", idioma.strip() or None)
    return {"trabalho": job}


@app.post("/api/enviar")
async def enviar(arquivo: UploadFile = File(...), idioma: str = Form("")):
    nome = Path(arquivo.filename or "musica.mp3")
    ext = nome.suffix.lower()
    if ext not in {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus"}:
        raise HTTPException(400, "Formato não suportado. Envie um MP3 (ou WAV/OGG/FLAC/M4A).")
    dados = await arquivo.read()
    if not dados:
        raise HTTPException(400, "Arquivo vazio.")
    musica_id = hashlib.sha1(dados).hexdigest()[:16]

    if (MUSICAS / musica_id / "song.json").exists():
        return {"pronto": True, "id": musica_id}
    with TRAVA:
        for jid, t in TRABALHOS.items():
            if t["musica_id"] == musica_id and t["tipo"] == "musica" and t["estado"] in ("na_fila", "processando"):
                return {"pronto": False, "trabalho": jid, "id": musica_id}

    caminho = UPLOADS / f"{musica_id}{ext}"
    caminho.write_bytes(dados)
    titulo, artista = _ler_tags(caminho)
    titulo = titulo or nome.stem
    job = _novo_trabalho("musica", musica_id, titulo, caminho, titulo, artista, idioma.strip() or None)
    return {"pronto": False, "trabalho": job, "id": musica_id}


@app.get("/api/trabalhos")
def listar_trabalhos():
    agora = time.time()
    with TRAVA:
        itens = [dict(t) for t in TRABALHOS.values()
                 if t["estado"] in ("na_fila", "processando") or agora - t["criado"] < 600]
    itens.sort(key=lambda t: t["criado"])
    return itens


# =========================================================================== YouTube
class PedidoYouTube(BaseModel):
    video_id: str = Field(pattern=r"^[A-Za-z0-9_-]{11}$")
    titulo: str = Field(default="Música do YouTube", max_length=200)
    idioma: str = Field(default="", max_length=12, pattern=r"^([a-z]{2,3}(-[A-Za-z]{2,4})?)?$")


@app.get("/api/youtube/buscar")
def buscar_youtube(q: str = Query(min_length=2, max_length=120)):
    from youtube import buscar
    try:
        return buscar(q)
    except Exception as e:
        raise HTTPException(502, "Não foi possível pesquisar no YouTube. Confira a conexão e atualize o yt-dlp.") from e


@app.post("/api/youtube/adicionar")
def adicionar_youtube(pedido: PedidoYouTube):
    musica_id = hashlib.sha1(f"youtube:{pedido.video_id}".encode()).hexdigest()[:16]
    with TRAVA:
        if (MUSICAS / musica_id / "song.json").exists():
            return {"pronto": True, "id": musica_id}
        for jid, t in TRABALHOS.items():
            if t["musica_id"] == musica_id and t["estado"] in ("na_fila", "processando"):
                return {"pronto": False, "trabalho": jid, "id": musica_id}
        job = _novo_trabalho("youtube", musica_id, pedido.titulo,
                             pedido.video_id, pedido.idioma or None)
    return {"pronto": False, "trabalho": job, "id": musica_id}


# =========================================================================== celulares
class Central:
    """Liga os celulares (microfones) às telas de jogo abertas."""

    def __init__(self):
        self.jogos: set[WebSocket] = set()
        self.mics: dict[int, WebSocket] = {}

    async def para_jogos(self, texto: str):
        for ws in list(self.jogos):
            try:
                await ws.send_text(texto)
            except Exception:
                self.jogos.discard(ws)

    async def status(self):
        await self.para_jogos(json.dumps({"tipo": "status", "mics": sorted(self.mics)}))


CENTRAL = Central()


@app.websocket("/ws/jogo")
async def ws_jogo(ws: WebSocket):
    await ws.accept()
    CENTRAL.jogos.add(ws)
    await ws.send_text(json.dumps({"tipo": "status", "mics": sorted(CENTRAL.mics)}))
    # avisa os celulares que uma tela de jogo abriu (quem manda a voz para o PC reconecta o áudio)
    for mic in list(CENTRAL.mics.values()):
        try:
            await mic.send_text(json.dumps({"tipo": "jogo_conectado"}))
        except Exception:
            pass
    try:
        while True:
            msg = json.loads(await ws.receive_text())
            # jogo -> celular: feedback de pontuação, negociação do áudio (WebRTC) e atraso medido
            if msg.get("tipo") in ("estado", "rtc", "rtc_info"):
                mic = CENTRAL.mics.get(int(msg.get("n", 0)))
                if mic:
                    try:
                        await mic.send_text(json.dumps(msg))
                    except Exception:
                        pass
    except (WebSocketDisconnect, RuntimeError, ValueError):
        pass
    finally:
        CENTRAL.jogos.discard(ws)


@app.websocket("/ws/mic/{n}")
async def ws_mic(ws: WebSocket, n: int):
    if n not in (1, 2):
        await ws.close()
        return
    await ws.accept()
    antigo = CENTRAL.mics.get(n)
    if antigo:  # outro celular pegou este microfone: o antigo sai
        try:
            await antigo.send_text(json.dumps({"tipo": "substituido"}))
            await antigo.close()
        except Exception:
            pass
    CENTRAL.mics[n] = ws
    await CENTRAL.status()
    try:
        while True:
            d = json.loads(await ws.receive_text())
            if d.get("tipo") == "rtc":  # negociação do áudio do celular para o PC
                d["n"] = n
                await CENTRAL.para_jogos(json.dumps(d))
                continue
            m = d.get("m")
            m = round(float(m), 2) if isinstance(m, (int, float)) else None
            r = round(float(d.get("r", 0) or 0), 4)
            await CENTRAL.para_jogos(json.dumps({"tipo": "mic", "n": n, "m": m, "r": r}))
    except (WebSocketDisconnect, RuntimeError, ValueError, TypeError):
        pass
    finally:
        if CENTRAL.mics.get(n) is ws:
            del CENTRAL.mics[n]
            await CENTRAL.status()


@app.websocket("/ws/voz/{n}")
async def ws_voz(ws: WebSocket, n: int):
    """Áudio da voz do celular (PCM 16 bits, pacotes de 10 ms) repassado às telas de jogo.
    Via alternativa ao WebRTC: usa a mesma conexão que já funciona para as notas."""
    if n not in (1, 2):
        await ws.close()
        return
    await ws.accept()
    prefixo = bytes([n])
    try:
        while True:
            dados = await ws.receive_bytes()
            for jogo in list(CENTRAL.jogos):
                try:
                    await jogo.send_bytes(prefixo + dados)
                except Exception:
                    CENTRAL.jogos.discard(jogo)
    except (WebSocketDisconnect, RuntimeError, KeyError):
        pass


@app.get("/api/rede")
def info_rede():
    ip = ip_local()
    base = f"https://{ip}:{PORTA_CEL}"
    outros = [{"ip": i, "adaptador": n, "url": f"https://{i}:{PORTA_CEL}/mic"} for i, n in ips_da_rede() if i != ip]
    return {"ip": ip, "https": HTTPS_OK, "porta": PORTA_CEL, "wifi": nome_do_wifi(),
            "mics": {"1": f"{base}/mic/1", "2": f"{base}/mic/2"}, "outros": outros,
            "conectados": sorted(CENTRAL.mics)}


@app.get("/api/qr")
def qr(texto: str):
    try:
        import qrcode
        import qrcode.image.svg
    except ImportError:
        raise HTTPException(404, "qrcode não instalado")
    img = qrcode.make(texto, image_factory=qrcode.image.svg.SvgPathImage, box_size=12, border=2)
    buf = io.BytesIO()
    img.save(buf)
    return Response(buf.getvalue(), media_type="image/svg+xml")


@app.get("/mic/{n}")
def pagina_mic(n: int):
    if n not in (1, 2):
        raise HTTPException(404)
    return FileResponse(WEB / "mic.html")


@app.get("/mic")
def pagina_mic_padrao():
    return FileResponse(WEB / "mic.html")


@app.get("/")
def inicio():
    return FileResponse(WEB / "index.html")


@app.get("/musicas")
@app.get("/musicas/")
def pagina_musicas():
    return FileResponse(WEB / "musicas.html")


app.mount("/musicas", StaticFiles(directory=MUSICAS), name="musicas")
app.mount("/", StaticFiles(directory=WEB), name="web")


# =========================================================================== execução
def _qr_terminal(texto: str) -> str:
    """QR code desenhado com caracteres de bloco, para escanear direto da janela preta."""
    try:
        import qrcode
    except ImportError:
        return ""
    qr = qrcode.QRCode(border=3, error_correction=qrcode.constants.ERROR_CORRECT_L)
    qr.add_data(texto)
    qr.make(fit=True)
    m = qr.get_matrix()
    if len(m) % 2:
        m.append([False] * len(m[0]))
    # 2 linhas do QR por linha de texto; claro = bloco preenchido (terminal com fundo escuro)
    blocos = {(False, False): "█", (False, True): "▀", (True, False): "▄", (True, True): " "}
    return "\n".join("     " + "".join(blocos[(a, b)] for a, b in zip(m[y], m[y + 1])) for y in range(0, len(m), 2))


def imprimir_enderecos(ip: str):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    linha = "=" * 64
    wifi = nome_do_wifi()
    print()
    print("  " + linha)
    print("   KARAOKÊ STAGE")
    print(f"   O jogo (abra neste PC):  http://localhost:{PORTA}")
    print(f"   Buscar músicas no celular: http://{ip}:{PORTA}/musicas")
    print("  " + linha)
    if not HTTPS_OK:
        print("   Celulares desativados (falta o pacote 'cryptography').")
        print("   Rode o instalar.bat de novo.")
    elif ip == "127.0.0.1":
        print("   Não encontrei a rede deste PC. Conecte ao Wi-Fi ou cabo e reinicie.")
    else:
        print("   CELULAR COMO MICROFONE")
        print(f"   1. Conecte o celular no mesmo Wi-Fi deste PC{f':  {wifi}' if wifi else ''}")
        print("   2. Abra no navegador do celular:")
        print()
        print(f"        Microfone 1  ->  https://{ip}:{PORTA_CEL}/mic/1")
        print(f"        Microfone 2  ->  https://{ip}:{PORTA_CEL}/mic/2")
        print()
        print(f"   IP deste PC na rede: {ip}   (porta {PORTA_CEL})")
        print("   3. Se aparecer 'conexão não é particular': Avançado -> Continuar")
        qr = _qr_terminal(f"https://{ip}:{PORTA_CEL}/mic")
        if qr:
            print()
            print("   Ou aponte a câmera do celular para este QR code (escolhe o mic 1 ou 2):")
            print()
            print(qr)
        outros = [(i, n) for i, n in ips_da_rede() if i != ip]
        if outros:
            print()
            print("   Não conectou? Tente estes outros IPs deste PC:")
            for i, n in outros:
                print(f"        https://{i}:{PORTA_CEL}/mic" + (f"    ({n})" if n else ""))
    print("  " + linha)
    print("   Feche esta janela para encerrar o karaokê.\n")


async def _rodar():
    import uvicorn

    global HTTPS_OK
    servidores = [uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=PORTA, log_level="warning"))]
    ip = ip_local()
    try:
        crt, key = garantir_certificado(ip)
        servidores.append(uvicorn.Server(uvicorn.Config(
            app, host="0.0.0.0", port=PORTA_CEL, log_level="warning",
            ssl_certfile=str(crt), ssl_keyfile=str(key))))
        HTTPS_OK = True
    except Exception as e:  # noqa: BLE001
        print(f"  [aviso] HTTPS para celulares desativado: {e}")

    imprimir_enderecos(ip)
    if not os.environ.get("KARAOKE_SEM_NAVEGADOR"):
        threading.Timer(1.5, lambda: webbrowser.open(f"http://localhost:{PORTA}")).start()
    await asyncio.gather(*(s.serve() for s in servidores))


if __name__ == "__main__":
    try:
        asyncio.run(_rodar())
    except KeyboardInterrupt:
        pass
