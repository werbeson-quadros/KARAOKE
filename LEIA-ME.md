# 🎤 Karaokê Stage

Karaokê inspirado no modo vocal do **Rock Band**. Você envia um MP3, a IA separa a
voz principal, transforma a melodia em uma **linha de notas** que rola na tela, e o
jogo ouve você pelo microfone: **cantou afinado dentro da linha, pontua; fora, não**.
Dá para jogar **solo ou em dueto**, com o microfone do PC ou **usando o celular como microfone**.

## Como instalar (Windows, uma vez só)

1. Instale o **Python 3.11 ou 3.12**: https://www.python.org/downloads/
   (marque **"Add Python to PATH"** na instalação).
2. Dê dois cliques em **`instalar.bat`**.
   - Se tiver placa **NVIDIA**, responda `s` para usar a GPU (separação ~10× mais rápida).
   - Responda `S` para instalar a **letra automática** (Whisper).
3. Pronto. A primeira música vai baixar os modelos de IA (~80 MB do Demucs e ~500 MB do Whisper).

> Já tinha instalado a versão anterior? Não precisa reinstalar: o `iniciar.bat` instala
> sozinho os pacotes novos na primeira vez.

## Como jogar

1. Dê dois cliques em **`iniciar.bat`**. O navegador abre em `http://localhost:8000`.
2. Arraste um ou vários **MP3** em **Adicionar músicas**. Eles entram numa fila
   (CPU: 1 a 4 min por música; GPU: segundos).
3. Escolha o **modo**, os **microfones** no painel *Partida*.
4. Clique no **▶** de uma música da **Biblioteca**. Use **fone de ouvido**.

## Buscar pelo nome no YouTube (PC ou celular)

1. Abra **Buscar músicas** no jogo ou acesse `http://<IP-do-PC>:8000/musicas`
   no navegador de um celular na mesma rede. A janela do programa mostra o endereço.
   A página também funciona em `https://<IP-do-PC>:8443/musicas`.
2. Digite pelo menos duas letras do título ou artista. As sugestões mostram as
   gravações encontradas no YouTube, com canal, capa e duração.
3. Toque na gravação desejada. O PC baixa apenas o áudio com **yt-dlp**, separa
   voz e instrumental e prepara as notas usando o processamento habitual.
4. Quando existe uma legenda utilizável, seu texto é aproveitado e cada palavra
   é alinhada à voz isolada (legendas manuais têm preferência). Sem legenda, ou
   se ela falhar, o **Whisper** transcreve a voz e sincroniza as palavras.
5. Acompanhe **Em preparação**. A música pronta aparece automaticamente na biblioteca
   do jogo aberto no PC. Você pode fechar a página do celular enquanto o PC trabalha.

Pedidos simultâneos da mesma gravação compartilham o mesmo processamento.
São aceitas gravações de até 20 minutos; transmissões ao vivo não são aceitas.
Falhas de download aparecem na fila e permitem tentar novamente.

O `iniciar.bat` instala as novas dependências. Para atualizar o extrator quando
o YouTube mudar, rode `.venv\Scripts\python -m pip install -U "yt-dlp[default]"`.
O FFmpeg instalado é aproveitado; se não existir, usamos o executável do pacote
`imageio-ffmpeg`. Para a extração do YouTube, instale também Node.js 22+ ou Deno
(runtime JavaScript usado pelo yt-dlp). O Whisper agora faz parte da instalação padrão.
Se o celular não conectar, permita o Python no Firewall do Windows em redes privadas.

## Letra durante o jogo

A letra fica em uma linha central, com a próxima linha sempre visível. A cor
avança dentro de cada palavra no tempo da voz. Nas introduções e pausas, uma
contagem avisa quando voltar a cantar. As linhas se ajustam ao tamanho da tela
e não dependem da divisão das notas da melodia.

As palavras da legenda são alinhadas ao áudio da voz isolada pelo Whisper,
em vez de apenas dividir igualmente o tempo de cada frase. Sem legenda,
o Whisper transcreve o canto e faz o mesmo alinhamento. O modelo padrão agora
é `medium` (mais preciso e mais lento); seu primeiro uso baixa os pesos para
`modelos/whisper`. `KARAOKE_WHISPER=small` permite priorizar velocidade.

Para músicas já processadas, abra os detalhes da música e clique em
**Refazer e sincronizar letra**. Quando a legenda original foi salva, o botão
**Melhorar sincronização** mantém seu texto. A operação usa a voz já separada,
sem refazer o instrumental ou as notas. Palavras que não puderem ser alinhadas
mantêm os tempos anteriores e são indicadas como aproximadas nos detalhes.
O alinhamento é automático: letra errada, coros e efeitos fortes podem exigir
correção; não há garantia de sincronização perfeita em todas as gravações.

## Biblioteca

Toda música processada fica salva em `musicas/` (voz separada, instrumental, melodia e letra)
e aparece na biblioteca. Nunca é preciso processar de novo, mesmo fechando o programa.

- **Buscar** por título ou artista, **ordenar** (recentes, A–Z, artista, duração, recorde) e
  **filtrar** (com letra, sem letra, nunca cantadas).
- Título e artista vêm das tags do MP3 quando existem.
- No **⋯** de cada música:
  - editar título e artista;
  - ver os recordes por modo;
  - **gerar ou refazer a letra** depois (por exemplo, se instalou o Whisper depois);
  - definir **quem canta cada frase** no dueto;
  - apagar a música.

## Ouvir a própria voz na caixa de som (retorno)

Marque **🔊 Minha voz sai junto com a música** no painel *Partida*. Também dá para marcar nos
ajustes (⚙️) ou no menu de pausa (ESC), durante a música. Aparecem o volume da sua voz e um
**reverb** opcional (eco de palco).

**Atraso:** a voz vai do microfone direto para a saída de som, sem passar por nenhum efeito do
navegador. Cancelamento de eco, supressão de ruído e ganho automático ficam desligados, porque
cada um deles atrasa. O jogo também pede ao Windows o menor buffer de áudio possível. Abaixo
do checkbox aparece o **atraso estimado**: até ~30 ms o ouvido não percebe.

Para o atraso ficar o menor possível:
- **Não use fone ou caixa Bluetooth.** O Bluetooth sozinho acrescenta 150–250 ms. Use fone com fio ou caixa no P2/USB.
- Use o **Chrome ou o Edge**.
- No Windows, em *Configurações de som → Propriedades do dispositivo*, desligue os **"Aprimoramentos de áudio"**
  do microfone e da saída. Deixe os dois em **48000 Hz**.
- Microfone USB ou placa de som USB costumam ter menos atraso que a entrada do notebook.
- **Microfonia** (apito): use fone, ou deixe o microfone longe e de costas para a caixa, e abaixe o volume da voz.

### Voz de quem canta no celular

Na tela do celular, em **"Onde sai a minha voz"**, cada cantor escolhe:

| Opção | Atraso típico | Quando usar |
|---|---|---|
| 🔇 **Não sair** | — | Só pontuar (padrão). |
| 🎧 **Fone do celular** | ~20–40 ms | Fone **com fio** plugado no celular. É a opção com menos atraso. |
| 🔊 **Caixa do PC (Wi-Fi)** | ~50–120 ms | A voz sai na caixa junto com a música, como num karaokê de verdade. |

Para a **caixa do PC** existem duas vias, escolhidas em **Modo de envio** na tela do celular:

| Modo | Como funciona |
|---|---|
| **Automático** (padrão) | Tenta o WebRTC. Se não conectar em 5 s, usa a conexão direta sozinho. |
| **Só WebRTC** | A tecnologia de chamada de vídeo, por UDP. É o menor atraso, mas pode ser bloqueada por firewall ou roteador. |
| **Só conexão direta** | O áudio vai pela mesma conexão que já leva as notas. Funciona sempre que a página funciona. O PC guarda só 20–30 ms de reserva e acelera 1–3% para não acumular atraso. |

O atraso **medido de verdade** e a via em uso aparecem na tela do celular e no botão 📱 Celulares do jogo.
Se aparecer **"🔊 Clique aqui para liberar o som"** no PC, clique: o navegador só toca som depois de um
clique na página.

Para ficar mais rápido:
- **Wi-Fi de 5 GHz**, com o celular perto do roteador. Melhor ainda se o PC estiver no **cabo**.
- Ninguém baixando ou assistindo vídeo na mesma rede.

### Captação do celular (se estiver sensível demais)

Na seção **Captação do microfone** da tela do celular:
- **Volume da captação:** diminui o quanto o celular "escuta". Começa em 70%.
- **Ignorar sons abaixo de:** a linha branca na barra. O que fica abaixo dela não pontua e não é enviado.
- **🤫 Calibrar:** com a música tocando, fique 3 s em silêncio. O celular mede o ruído da sala e põe a linha logo acima.
- **Não enviar som quando eu não estiver cantando:** corta o microfone nos silêncios. Isso evita que a
  música da caixa volte pelo celular, o que causaria eco e microfonia.

O volume das vozes dos celulares na caixa se ajusta no 📱 Celulares ou no menu de pausa (ESC).
O reverb vale para todas as vozes.

## Celular como microfone (rotas `/mic/1` e `/mic/2`)

| Rota | Para quem |
|---|---|
| `https://<IP-do-PC>:8443/mic/1` | Microfone do jogador 1 |
| `https://<IP-do-PC>:8443/mic/2` | Microfone do jogador 2 |

1. O celular precisa estar na **mesma rede Wi-Fi** do PC.
2. Ao rodar o `iniciar.bat`, a **janela preta mostra o IP exato** deste PC, os endereços do
   Microfone 1 e 2, o nome do Wi-Fi e um **QR code** para escanear direto do terminal.
   Exemplo:
   ```
   CELULAR COMO MICROFONE
   1. Conecte o celular no mesmo Wi-Fi deste PC:  Casa_5G
   2. Abra no navegador do celular:
        Microfone 1  ->  https://192.168.0.15:8443/mic/1
        Microfone 2  ->  https://192.168.0.15:8443/mic/2
   IP deste PC na rede: 192.168.0.15   (porta 8443)
   ```
   O programa ignora placas virtuais (WSL/Hyper-V, VirtualBox, VMware, VPN) e escolhe a do
   Wi-Fi ou cabo. Se o PC tiver outras redes, elas aparecem embaixo como alternativas.
   Os mesmos dados ficam no botão **📱 Celulares** do jogo.
3. Na 1ª vez o navegador avisa que a conexão "não é particular". É normal: o certificado
   é deste PC, não de um site. Toque em **Avançado → Continuar**.
   O HTTPS é obrigatório, porque sem ele o celular não libera o microfone.
4. Toque em **"Ligar o microfone"** e permita o acesso. A tela fica acesa sozinha.
   O celular mostra a nota que você canta e **acende em dourado** quando você está afinado.
5. Se o celular não abrir a página, libere o **Python** no Firewall do Windows para
   **redes privadas** (o Windows pergunta na 1ª vez que o `iniciar.bat` roda).

O celular calcula a afinação sozinho e manda só a nota pela rede, então o Wi-Fi não pesa.
Se a pontuação do celular parecer atrasada, ajuste **Atraso dos celulares** em ⚙️.

## Modos

| Modo | Como funciona |
|---|---|
| **Solo** | Um cantor canta tudo. |
| **Dueto** | Cada frase é do jogador 1, do 2 ou dos dois (cores azul / rosa / roxo na pista). Cada um só pontua nas suas frases. |
| **Dueto juntos** | Os dois cantam a música inteira, cada um com a sua pontuação. Bom para disputa. |

No dueto, o jogo divide as frases sozinho:

- Se percebe **duas vozes de alturas diferentes** (ex.: homem e mulher), cada uma vira um jogador.
- Senão, alterna por **seções** da música.

Como isso é um palpite, dá para corrigir frase por frase no **⋯ → Quem canta cada frase**.

## Na tela

| Elemento | O que é |
|---|---|
| Tubos | As notas da voz original. Quanto mais alto, mais aguda. A espessura é a sua margem de erro. |
| Linha vertical brilhante | O "agora". Cante a nota que está passando por ela. |
| Seta | A sua voz. No solo: **amarela** = afinado, **rosa** = fora. No dueto: azul = jogador 1, rosa = jogador 2 (brilha quando afinado). |
| Tubo acendendo | Trechos cantados certo. |
| INCRÍVEL / ÓTIMO / BOM… | Avaliação de cada frase (no dueto, uma para cada jogador). |
| x1 – x4 | Multiplicador: sobe com frases boas, mantém com frases medianas e perde sequência aos poucos nas frases muito fracas. |
| Estrelas | Enchem conforme a pontuação. Estrelas douradas = desempenho perfeito. |

Como no Rock Band, **a oitava não importa**: pode cantar uma oitava abaixo ou acima.

| Dificuldade | Margem |
|---|---|
| Fácil | ±2 semitons |
| Médio | ±1,2 semitom |
| Difícil | ±0,75 semitom |
| Expert | ±0,45 semitom |

**ESC** pausa (lá dá para ajustar o volume da música e da *voz guia*, que é a voz original baixinha).

## Ajustes finos

- **Pontuação "atrasada"**: aumente o *Atraso do microfone* (PC) ou *Atraso dos celulares*.
  Bluetooth costuma precisar de 200–300 ms.
- **Sem fone**: ligue *Cancelamento de eco*, senão o microfone capta a música.
- **Variáveis de ambiente** (opcional, antes do `iniciar.bat`):
  - `KARAOKE_LETRAS=0` desliga a transcrição da letra.
  - `KARAOKE_WHISPER=medium` usa um modelo de letra mais preciso (e mais lento).
  - `KARAOKE_PORTA=8080` muda a porta do jogo.
  - `KARAOKE_PORTA_CEL=9443` muda a porta dos celulares.
  - `KARAOKE_IP=192.168.0.10` força o IP mostrado no QR code (PC com várias redes).

## Como funciona por dentro

```
MP3 ──► Demucs (htdemucs) ──► voz isolada ──► pYIN (afinação a cada 10 ms)
                       └──► instrumental        │
                                                ▼
              notas → preservação do registro original → frases → divisão das vozes do dueto
              letra com tempo por palavra (faster-whisper, opcional)
                                                ▼
                                   musicas/<id>/song.json   (a biblioteca)

PC:      microfone ──► YIN ──┐
Celular: microfone ──► YIN ──┴─ WebSocket (wss://:8443/ws/mic/N) ──► jogo ──► pontos
                                            ◄── feedback "afinado" ───┘
```

```
KARAOKE/
├── instalar.bat / iniciar.bat
├── requirements.txt
├── servidor/
│   ├── server.py          API, biblioteca, fila, HTTPS e WebSocket dos celulares
│   ├── processamento.py   separação de voz, melodia → notas → frases, letra
│   └── musica.py          preservação do registro original e divisão das vozes do dueto
├── web/
│   ├── index.html, style.css, game.js   o jogo e a biblioteca
│   ├── mic.html, mic.css, mic.js        a página do celular (/mic/1, /mic/2)
│   └── pitch.js                         detector de afinação (YIN)
├── musicas/               biblioteca: músicas processadas
├── uploads/               MP3 originais enviados
└── certificado/           certificado HTTPS deste PC (criado sozinho)
```

## Limitações conhecidas

- A linha é gerada automaticamente: em músicas com **backing vocals** fortes ou coros, algumas
  notas podem vir do vocal de apoio. Trechos falados/rap viram notas "difíceis".
- O Demucs separa "voz" de "instrumentos", mas não separa um cantor do outro. Por isso, no dueto,
  as duas partes vêm da mesma linha de melodia, dividida por frase. Partes em que os dois cantam
  **notas diferentes ao mesmo tempo** (harmonia) seguem só a voz mais forte.
- A letra do Whisper pode errar palavras, principalmente com muito efeito na voz.
- Recordes ficam salvos no navegador do PC (por música e modo).
