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
```
