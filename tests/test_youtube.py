import io
import json
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "servidor"))
import youtube
import processamento
import numpy as np


class LegendasTest(unittest.TestCase):
    def test_tempos_por_palavra(self):
        dados = {"events": [{"tStartMs": 1000, "dDurationMs": 2000, "segs": [
            {"utf8": "Uma", "tOffsetMs": 0}, {"utf8": "canção", "tOffsetMs": 700}]}]}
        self.assertEqual(youtube.palavras_json3(dados), [
            {"t0": 1.0, "t1": 1.7, "w": "Uma"}, {"t0": 1.7, "t1": 3.0, "w": "canção"}])

    def test_legenda_manual_e_cues_repetidos(self):
        evento = {"tStartMs": 0, "dDurationMs": 2000, "segs": [{"utf8": "<i>Uma</i> canção"}]}
        self.assertEqual(youtube.palavras_json3({"events": [evento, evento]}), [
            {"t0": 0.0, "t1": 1.0, "w": "Uma"}, {"t0": 1.0, "t1": 2.0, "w": "canção"}])

    def test_vazia_invalida_e_anotacao(self):
        dados = {"events": [{"tStartMs": 0, "dDurationMs": 2000, "segs": [{"utf8": "[Música]"}]},
                             {"tStartMs": -100, "dDurationMs": 50, "segs": [{"utf8": "x"}]}]}
        self.assertEqual(youtube.palavras_json3(dados), [])

    def test_notas_musicais_nao_descartam_letra(self):
        letra = youtube.palavras_json3({"events": [{"tStartMs": 0, "dDurationMs": 2000,
            "segs": [{"utf8": "[Cantando] ♪ Uma canção ♫"}]}]})
        self.assertEqual([p["w"] for p in letra], ["Uma", "canção"])

    def test_manual_antes_de_automatica(self):
        class YDL:
            def urlopen(self, url):
                self.url = url
                return io.BytesIO(json.dumps({"events": [{"tStartMs": 0, "dDurationMs": 1000,
                    "segs": [{"utf8": "Canção"}]}]}).encode())
        ydl = YDL()
        letra, info = youtube._legenda(ydl, {"subtitles": {"pt": [{"ext": "json3", "url": "manual"}]},
            "automatic_captions": {"pt-orig": [{"ext": "json3", "url": "auto"}]}}, None)
        self.assertTrue(letra)
        self.assertEqual(ydl.url, "manual")
        self.assertIn("manual", info)

    def test_falha_de_legenda_permite_fallback(self):
        class YDL:
            def urlopen(self, url):
                raise OSError("indisponível")
        self.assertEqual(youtube._legenda(YDL(), {"subtitles": {
            "pt": [{"ext": "json3", "url": "indisponivel"}]}}, None), ([], ""))

    def test_nao_prefere_traducao_automatica(self):
        class YDL:
            def urlopen(self, url):
                self.url = url
                return io.BytesIO(b'{"events":[{"dDurationMs":1000,"segs":[{"utf8":"Song"}]}]}')
        ydl = YDL()
        youtube._legenda(ydl, {"automatic_captions": {
            "pt": [{"ext": "json3", "url": "traducao"}],
            "en-orig": [{"ext": "json3", "url": "original"}]}}, "pt")
        self.assertEqual(ydl.url, "original")


class PipelineTest(unittest.TestCase):
    def preparar(self, letra):
        from contextlib import ExitStack
        with tempfile.TemporaryDirectory() as pasta, ExitStack() as pilha:
            pilha.enter_context(patch.object(processamento, "separar_voz", return_value=(np.zeros((2, 200)), np.zeros((2, 200)), 100)))
            pilha.enter_context(patch.object(processamento, "salvar_audio", return_value="teste.ogg"))
            pilha.enter_context(patch.object(processamento, "detectar_afinacao", return_value=([], [], [])))
            pilha.enter_context(patch.object(processamento, "segmentar_notas", return_value=([], 0)))
            pilha.enter_context(patch.object(processamento, "sincronizar_letra", side_effect=
                lambda voz, sr, p, info, cb, idioma: (p, {"metodo": "whisper_align", "aproximados": 0})))
            transcrever = pilha.enter_context(patch.object(processamento, "transcrever_letra", return_value=([{"t0": 0, "t1": 1, "w": "Whisper"}], "pt")))
            dados = processamento.processar(Path("audio.wav"), Path(pasta), "Teste", lambda *_: None,
                letra_externa=letra, info_externa="YouTube", fonte={"tipo": "youtube", "id": "abcdefghijk"})
            return dados, transcrever.call_count

    def test_legenda_pula_whisper_e_limita_duracao(self):
        dados, chamadas = self.preparar([{"t0": 0, "t1": 5, "w": "Legenda"}])
        self.assertEqual(chamadas, 0)
        self.assertEqual(dados["letra"], [{"t0": 0, "t1": 2.0, "w": "Legenda"}])
        self.assertEqual(dados["fonte"]["tipo"], "youtube")

    def test_sem_legenda_usa_whisper(self):
        dados, chamadas = self.preparar([])
        self.assertEqual(chamadas, 1)
        self.assertEqual(dados["letra"][0]["w"], "Whisper")

    def test_legenda_fora_do_audio_usa_whisper(self):
        _, chamadas = self.preparar([{"t0": 10, "t1": 11, "w": "Fora"}])
        self.assertEqual(chamadas, 1)


class BuscaTest(unittest.TestCase):
    def test_download_so_audio_com_legenda_indisponivel(self):
        class YDL:
            def __init__(self, opts): self.opts = opts
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def extract_info(self, url, download=False):
                self.url = url
                return {"id": "abcdefghijk", "duration": 180, "title": "Teste", "artist": "Artista"}
            def process_info(self, info):
                Path(self.opts["outtmpl"].replace("%(ext)s", "wav")).write_bytes(b"audio")
        with tempfile.TemporaryDirectory() as pasta, patch.object(youtube, "_ydl", return_value=YDL), patch.object(youtube.shutil, "which", return_value="ffmpeg"):
            audio, titulo, artista, letra, info = youtube.baixar("abcdefghijk", Path(pasta), lambda *_: None)
            self.assertTrue(audio.exists())
            self.assertEqual((titulo, artista, letra, info), ("Teste", "Artista", [], ""))

    def test_filtro_cache_e_termo(self):
        youtube._CACHE.clear()
        class YDL:
            chamadas = 0
            def __init__(self, opts): pass
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def extract_info(self, termo, download=False):
                YDL.chamadas += 1
                self.assert_termo = termo
                return {"entries": [
                    {"id": "abcdefghijk", "title": "Canção", "duration": 180},
                    {"id": "12345678901", "duration": 9999},
                    {"id": "98765432101", "live_status": "is_live"},
                    {"id": "../bad"}]}
        with patch.object(youtube, "_ydl", return_value=YDL):
            self.assertEqual(len(youtube.buscar("Canção")), 1)
            self.assertEqual(len(youtube.buscar("canção")), 1)
            self.assertEqual(YDL.chamadas, 1)

    def test_id_nao_aceita_url_ou_caminho(self):
        for video in ["../arquivo", "https://youtube.com", "", "a" * 12]:
            with self.assertRaises(ValueError): youtube.validar_id(video)


class HTTPTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import socket
        import uvicorn
        import server
        cls.server = server
        cls.temporario = tempfile.TemporaryDirectory()
        cls.musicas = patch.object(server, "MUSICAS", Path(cls.temporario.name))
        cls.musicas.start()
        cls.socket = socket.socket()
        cls.socket.bind(("127.0.0.1", 0))
        cls.base = f"http://127.0.0.1:{cls.socket.getsockname()[1]}"
        cls.http = uvicorn.Server(uvicorn.Config(server.app, log_level="error"))
        cls.thread = threading.Thread(target=lambda: cls.http.run(sockets=[cls.socket]), daemon=True)
        cls.thread.start()
        limite = time.monotonic() + 10
        while not cls.http.started and time.monotonic() < limite: time.sleep(0.02)
        if not cls.http.started: raise RuntimeError("Servidor de teste não iniciou")

    @classmethod
    def tearDownClass(cls):
        cls.http.should_exit = True
        cls.thread.join(5)
        cls.musicas.stop()
        cls.temporario.cleanup()

    def pedido(self, caminho, dados=None):
        req = Request(self.base + caminho, data=json.dumps(dados).encode() if dados is not None else None,
                      headers={"Content-Type": "application/json"})
        with urlopen(req, timeout=5) as r: return r.status, r.read()

    def test_pagina_barra_e_assets(self):
        for url in ("/musicas", "/musicas/", "/musicas.css", "/musicas.js"):
            self.assertEqual(self.pedido(url)[0], 200)
        self.assertIn(b'role="combobox"', self.pedido("/musicas")[1])

    def test_pesquisa_e_validacao(self):
        with patch.object(youtube, "buscar", return_value=[{"id": "abcdefghijk"}]):
            self.assertEqual(json.loads(self.pedido("/api/youtube/buscar?q=teste")[1]), [{"id": "abcdefghijk"}])
        for caminho, dados in [("/api/youtube/buscar?q=a", None), ("/api/youtube/adicionar", {"video_id": "../../bad"})]:
            with self.assertRaises(HTTPError) as e: self.pedido(caminho, dados)
            self.assertEqual(e.exception.code, 422)

    def test_erro_busca(self):
        with patch.object(youtube, "buscar", side_effect=OSError("offline")):
            with self.assertRaises(HTTPError) as e: self.pedido("/api/youtube/buscar?q=teste")
            self.assertEqual(e.exception.code, 502)

    def test_refazer_notas_e_letra_compartilham_fila_da_musica(self):
        server = self.server
        musica_id = 'notasteste'
        pasta = server.MUSICAS / musica_id
        pasta.mkdir(exist_ok=True)
        (pasta / 'song.json').write_text(json.dumps({'titulo': 'Teste', 'notas': [], 'frases': [], 'duracao': 1}), encoding='utf-8')
        with patch.object(server.FILA, 'put') as colocar:
            a = json.loads(self.pedido('/api/musicas/' + musica_id + '/notas', {})[1])
            b = json.loads(self.pedido('/api/musicas/' + musica_id + '/letra', {'idioma': 'pt'})[1])
            self.assertEqual(a, b)
            self.assertEqual(colocar.call_count, 1)
        server.TRABALHOS.pop(a['trabalho'], None)

    def test_deduplicacao_e_musica_pronta(self):
        server = self.server
        with patch.object(server.FILA, "put") as colocar:
            pedido = {"video_id": "abcdefghijk", "titulo": "Teste"}
            a = json.loads(self.pedido("/api/youtube/adicionar", pedido)[1])
            b = json.loads(self.pedido("/api/youtube/adicionar", pedido)[1])
            self.assertEqual(a, b)
            self.assertEqual(colocar.call_count, 1)
        pasta = server.MUSICAS / a["id"]
        pasta.mkdir()
        (pasta / "song.json").write_text("{}")
        pronto = json.loads(self.pedido("/api/youtube/adicionar", pedido)[1])
        self.assertTrue(pronto["pronto"])
        server.TRABALHOS.clear()

    def test_fila_executa_download_e_publica_no_catalogo(self):
        letra = [{"t0": 0, "t1": 1, "w": "Legenda"}]
        def baixar(video_id, destino, progresso, idioma):
            arquivo = destino / "audio.wav"
            arquivo.write_bytes(b"audio")
            return arquivo, "Canção preparada", "Artista", letra, "YouTube"
        def processar(arquivo, destino, titulo, progresso, idioma, artista, **opcoes):
            self.assertTrue(arquivo.exists())
            self.assertEqual(opcoes["letra_externa"], letra)
            destino.mkdir()
            (destino / "song.json").write_text(json.dumps({"titulo": titulo,
                "artista": artista, "letra": letra, "notas": [], "frases": [], "duracao": 2}), encoding="utf-8")
        with patch.object(youtube, "baixar", side_effect=baixar), patch.object(processamento, "processar", side_effect=processar):
            pedido = {"video_id": "12345678901", "titulo": "Escolhida"}
            r = json.loads(self.pedido("/api/youtube/adicionar", pedido)[1])
            limite = time.monotonic() + 5
            while self.server.TRABALHOS[r["trabalho"]]["estado"] in ("na_fila", "processando") and time.monotonic() < limite:
                time.sleep(0.02)
            self.assertEqual(self.server.TRABALHOS[r["trabalho"]]["estado"], "pronto")
            catalogo = json.loads(self.pedido("/api/musicas")[1])
            self.assertTrue(any(m["id"] == r["id"] and m["tem_letra"] for m in catalogo))


if __name__ == "__main__":
    unittest.main()
