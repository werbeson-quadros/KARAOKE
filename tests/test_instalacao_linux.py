"""Testa o fluxo Bash sem instalar pacotes nem alterar o ambiente real."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
BASH = (r'C:\Program Files\Git\bin\bash.exe' if os.name == 'nt' else shutil.which('bash'))


def posix(path):
    path = Path(path).resolve()
    if os.name == 'nt':
        return '/' + path.drive[0].lower() + path.as_posix()[2:]
    return str(path)


@unittest.skipUnless(BASH and Path(BASH).exists(), 'Bash indisponivel')
class InstalacaoLinuxTest(unittest.TestCase):
    def setUp(self):
        # TemporaryDirectory remove apenas este diretorio verificado em .cache.
        cache = ROOT / '.cache'
        cache.mkdir(exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='linux install ', dir=cache)
        self.addCleanup(self.temp.cleanup)
        self.pasta = Path(self.temp.name).resolve()
        assert self.pasta.is_relative_to(cache.resolve())
        for nome in ('instalar.sh', 'iniciar.sh', 'requirements.txt'):
            shutil.copy2(ROOT / nome, self.pasta / nome)
        self.bin = self.pasta / 'bin'
        self.bin.mkdir()
        (self.bin / 'uname').write_text('#!/usr/bin/env bash\nprintf "Linux\\n"\n', encoding='utf-8', newline='\n')
        self.python = self.bin / 'python-falso'
        self.python.write_text('''#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" >> "$CALL_LOG"
if [[ "${1:-}" == -m && "${2:-}" == venv ]]; then
  mkdir -p "$3/bin"
  cp "$0" "$3/bin/python"
  chmod +x "$3/bin/python"
fi
''', encoding='utf-8', newline='\n')
        subprocess.run([BASH, '--noprofile', '--norc', '-c', 'chmod +x "$1" "$2"',
                        '--', posix(self.python), posix(self.bin / 'uname')], check=True, capture_output=True)

    def executar(self, script, *args, venv=None):
        env = dict(os.environ, CALL_LOG=posix(self.pasta / 'calls.txt'),
                   PYTHON_BIN=posix(self.python), KARAOKE_VENV=posix(venv or self.pasta / '.venv'))
        return subprocess.run([BASH, '--noprofile', '--norc', '-c',
                               'export PATH="$1:/usr/bin:/bin"; shift; exec bash "$@"',
                               '--', posix(self.bin), posix(self.pasta / script), *args],
                              env=env, cwd=ROOT, capture_output=True, text=True, encoding='utf-8', errors='replace')

    def test_sintaxe_e_finais_de_linha(self):
        for nome in ('instalar.sh', 'iniciar.sh'):
            self.assertNotIn(b'\r', (ROOT / nome).read_bytes())
            resultado = subprocess.run([BASH, '-n', posix(ROOT / nome)], capture_output=True)
            self.assertEqual(resultado.returncode, 0, resultado.stderr)

    def test_instala_e_inicia_com_caminho_contendo_espacos(self):
        resultado = self.executar('instalar.sh')
        self.assertEqual(resultado.returncode, 0, resultado.stderr)
        chamadas = (self.pasta / 'calls.txt').read_text(encoding='utf-8')
        self.assertIn('pip install torch torchaudio --index-url https://download.pytorch.org/whl/cpu', chamadas)
        self.assertIn('pip install -r ' + posix(self.pasta / 'requirements.txt'), chamadas)
        self.assertIn('pip check', chamadas)
        resultado = self.executar('iniciar.sh')
        self.assertEqual(resultado.returncode, 0, resultado.stderr)
        self.assertIn(posix(self.pasta / 'servidor/server.py'), (self.pasta / 'calls.txt').read_text(encoding='utf-8'))

    def test_nao_reutiliza_venv_windows(self):
        venv = self.pasta / '.venv'
        (venv / 'Scripts').mkdir(parents=True)
        resultado = self.executar('instalar.sh')
        self.assertNotEqual(resultado.returncode, 0)
        self.assertIn('nao e um ambiente virtual Linux valido', resultado.stderr)
        self.assertNotIn('pip install', (self.pasta / 'calls.txt').read_text(encoding='utf-8'))

    def test_argumento_invalido_e_python_ausente(self):
        self.assertEqual(self.executar('instalar.sh', '--invalido').returncode, 2)
        self.assertEqual(self.executar('instalar.sh', '--python').returncode, 2)
        resultado = self.executar('instalar.sh', '--python', '/nao/existe/python')
        self.assertNotEqual(resultado.returncode, 0)
        self.assertIn('Instale Python', resultado.stderr)

    def test_iniciar_sem_instalar(self):
        resultado = self.executar('iniciar.sh')
        self.assertNotEqual(resultado.returncode, 0)
        self.assertIn('instalar.sh primeiro', resultado.stderr)


if __name__ == '__main__':
    unittest.main()
