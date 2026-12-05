# Karaokê Stage

Jogo de karaokê local inspirado no modo vocal de Rock Band: separa voz e
instrumental com IA, extrai as notas e pontua sua afinação pelo microfone.
Tem modo solo e dueto, letras sincronizadas, busca no YouTube e celular como microfone.

## Instalar em outro computador (Windows)

1. Instale o [Git](https://git-scm.com/downloads/win) e o
   [Python 3.11 ou 3.12 de 64 bits](https://www.python.org/downloads/).
   Marque **Add Python to PATH** na instalação do Python.
2. Para buscar músicas no YouTube, instale também o
   [Node.js](https://nodejs.org/) 22 ou superior e abra um novo terminal.
3. No terminal, clone o projeto:

   ```powershell
   git clone https://github.com/werbeson-quadros/KARAOKE.git
   cd KARAOKE
   .\instalar.bat
   ```

4. O instalador pergunta se deseja usar uma GPU NVIDIA. Responda `s` se tiver
   uma placa compatível e o driver instalado; para usar a CPU, pressione Enter.
5. Quando terminar, execute:

   ```powershell
   .\iniciar.bat
   ```

O navegador abre em **http://localhost:8000**. Depois da instalação, basta dar
dois cliques em `iniciar.bat` sempre que quiser jogar.

A instalação e o primeiro processamento precisam de internet para baixar
dependências e modelos de IA. O modelo de letras padrão é `medium`; o download
pode ser grande e o processamento em CPU pode demorar. Para usar um modelo menor,
execute no Prompt de Comando:

```bat
set KARAOKE_WHISPER=small
iniciar.bat
```

O FFmpeg disponível no sistema é aproveitado; caso não exista, o projeto usa o
executável fornecido pelo pacote `imageio-ffmpeg`.

## Instalar em outro computador (Linux)

Use Python 3.10, 3.11 ou 3.12 de 64 bits (recomendado: 3.12).
O instalador usa CPU por padrão e reaproveita o mesmo `requirements.txt` do Windows.
Cada computador precisa criar seu ambiente virtual; não copie a `.venv` do Windows.

Em Ubuntu/Debian, instale os pacotes do sistema:

```bash
sudo apt update
sudo apt install git python3 python3-venv python3-pip ffmpeg libsndfile1 build-essential
```

Se o Python padrão da distribuição estiver fora da faixa suportada, instale
Python 3.11 ou 3.12 e o pacote `venv` correspondente antes de continuar.
Em outras distribuições, use os pacotes equivalentes do seu gerenciador.

Clone o projeto e execute o instalador como seu usuário normal:

```bash
git clone https://github.com/werbeson-quadros/KARAOKE.git
cd KARAOKE
bash instalar.sh
bash iniciar.sh
```

Para escolher explicitamente o Python:

```bash
bash instalar.sh --python /usr/bin/python3.12
```

O jogo abre em `http://localhost:8000`. Para buscar no YouTube, instale também
Node.js 22+ ou Deno. A primeira música baixa os modelos de IA pela internet.
O processamento por CPU pode demorar. O instalador não configura aceleração
NVIDIA/CUDA no Linux.

Para atualizar, feche o jogo e execute:

```bash
git pull --ff-only
bash instalar.sh
bash iniciar.sh
```

Você pode usar outro ambiente com `KARAOKE_VENV=.venv-linux bash instalar.sh`.
Nesse caso, use também `KARAOKE_VENV=.venv-linux bash iniciar.sh`.
Para reduzir o modelo de letras: `KARAOKE_WHISPER=small bash iniciar.sh`.
Para encerrar o servidor, pressione `Ctrl+C` no terminal.

## Celular como microfone

Conecte PC e celular à mesma rede. Use os endereços ou QR codes exibidos pelo
programa. O HTTPS local usa um certificado gerado automaticamente nessa máquina;
na primeira conexão, o navegador pode pedir que você aceite esse certificado.
Permita o Python no Firewall do Windows para redes privadas, se necessário.

## Atualizar

Feche o jogo e execute, dentro da pasta do projeto:

```powershell
git pull --ff-only
.\instalar.bat
.\iniciar.bat
```

## Músicas e dados locais

O GitHub guarda o código. As pastas `musicas/`, `uploads/`, `modelos/`,
`certificado/` e `.venv/` ficam fora do repositório. Cada computador cria seus
próprios certificados e ambiente Python e baixa os modelos quando precisar.

Para levar as músicas já processadas e seus dados salvos, feche o jogo nos dois
computadores e copie a pasta `musicas/` para a pasta do projeto na outra máquina.
Em um destino com músicas existentes, faça backup antes de substituir arquivos.

Veja [LEIA-ME.md](LEIA-ME.md) para os controles e os demais recursos do jogo.

## Verificações de desenvolvimento

Com as dependências instaladas:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
node tests/test_letra.js
node tests/test_pontuacao.js
node tests/test_ajuste_letra.js
```

## Melodia e letras de referência

Não há níveis de dificuldade: toda partida usa a melodia extraída da gravação,
com uma margem fixa de medição de 0,8 semitom e crédito parcial logo além dela.
Acertos e bônus de frase rendem 20% mais pontos. Frases medianas conservam o
multiplicador; uma frase muito fraca reduz a sequência em apenas um passo.
Os recordes das antigas regras
permanecem no navegador, separados dos recordes novos.

Para transcrições automáticas, o servidor consulta o [LRCLIB](https://lrclib.net/docs)
e, como segunda fonte, o [lyrics.ovh](https://github.com/NTag/lyrics.ovh).
As consultas enviam título e artista, sem áudio, e não exigem chave de API.
São aceitos apenas candidatos com título e artista correspondentes e diferença
de duração de até dois segundos. As legendas manuais são preservadas como fonte.
O texto de referência usa as palavras reconhecidas como âncoras temporais ou as
linhas LRC; depois é alinhado à voz isolada. A origem comunitária não garante que
a letra seja oficial. O lyrics.ovh fornece texto sem duração: só é usado se houver
correspondência suficiente com as palavras e tempos reconhecidos na gravação.
Sem resultado seguro, a legenda automática do YouTube é substituída por uma
nova transcrição da voz isolada. Legendas manuais são preservadas.
Os detalhes indicam palavras que continuaram com tempo aproximado.

Para uma música antiga, abra os detalhes e use **Refazer e sincronizar letra** ou
**Melhorar sincronização**, e **Refazer trilha de notas**. Reextrair notas preserva
os áudios e a letra, mas recalcula as frases e a distribuição automática do dueto.
Essa etapa é necessária para recuperar notas anteriormente descartadas ou mudadas
de oitava. A nova extração mantém ornamentos a partir de 30 ms e recupera falhas
de até 120 ms entre alturas próximas, com energia vocal. Não preenche silêncios.
Fala, consoantes sem altura definida, efeitos e vozes sobrepostas ainda podem
exigir revisão: a extração automática não equivale a uma partitura revisada.

## Controlar a passagem da letra e a cor amarela

Nos **detalhes da música** ou no menu de **pausa (ESC)**, use:

- **Velocidade da letra:** de 75% a 125%. Acelera ou desacelera o avanço da letra
  e da pintura amarela; ajuda quando a diferença de tempo aumenta ao longo da faixa.
- **Adiantar / atrasar a cor:** de -5 a +5 segundos. Se o amarelo chega antes da
  voz, use atraso positivo; se chega depois, use valor negativo.
- **Restaurar tempo original:** volta a 100% e zero segundos.

Os ajustes são salvos por música neste navegador. O áudio, as notas e a pontuação
continuam no tempo original da gravação. Para obter outra letra de uma música já
salva, use **Refazer e sincronizar letra** ou **Melhorar sincronização** nos detalhes.
