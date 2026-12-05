import io
import json
import sys
import unittest
from pathlib import Path
from urllib.error import HTTPError
from unittest.mock import patch

import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'servidor'))
import letras_api as api
import processamento as p


class SegundaApiTest(unittest.TestCase):
    def setUp(self):
        self.guia = [{'t0': i, 't1': i + .5, 'w': w}
                     for i, w in enumerate('uma longa noite sob a lua'.split())]

    def test_ovh_codifica_artista_e_titulo(self):
        with patch.object(api, 'urlopen', return_value=io.BytesIO(b'{"lyrics":"Texto"}')) as abrir:
            resultado = api.buscar_ovh('Titulo / A', 'Artista & B')
        self.assertEqual(resultado['plainLyrics'], 'Texto')
        self.assertIn('Artista%20%26%20B/Titulo%20%2F%20A', abrir.call_args.args[0].full_url)

    def test_ovh_falha_sem_interromper(self):
        for erro in (TimeoutError(), HTTPError('url', 404, 'Not found', {}, None)):
            with patch.object(api, 'urlopen', side_effect=erro):
                self.assertIsNone(api.buscar_ovh('Titulo', 'Artista'))

    def test_ovh_completa_ausencia_de_lrclib(self):
        with patch.object(api, 'buscar', return_value=None), \
             patch.object(api, 'buscar_ovh', return_value={'plainLyrics': 'uma longa noite sob a lua', 'url': 'ovh'}):
            palavras, fonte = api.corrigir('Titulo', 'Artista', 20, self.guia, 'YouTube · automática · pt')
        self.assertEqual(fonte['fonte'], 'lyrics.ovh')
        self.assertEqual([w['w'] for w in palavras], [w['w'] for w in self.guia])

    def test_ovh_nao_substitui_por_texto_incompativel(self):
        with patch.object(api, 'buscar', return_value=None), \
             patch.object(api, 'buscar_ovh', return_value={'plainLyrics': 'outra musica completamente diferente', 'url': 'ovh'}):
            palavras, fonte = api.corrigir('Titulo', 'Artista', 20, self.guia, 'pt')
        self.assertEqual(palavras, self.guia)
        self.assertIsNone(fonte)

    def test_manual_nao_consulta_nenhuma_api(self):
        with patch.object(api, 'buscar') as lrc, patch.object(api, 'buscar_ovh') as ovh:
            api.corrigir('Titulo', 'Artista', 20, self.guia, 'YouTube · manual · pt')
        lrc.assert_not_called()
        ovh.assert_not_called()

    def test_lrclib_valido_tem_prioridade(self):
        with patch.object(api, 'buscar', return_value={'id': 1, 'plainLyrics': 'uma longa noite sob a lua'}), \
             patch.object(api, 'buscar_ovh') as ovh:
            _, fonte = api.corrigir('Titulo', 'Artista', 20, self.guia, 'pt')
        self.assertEqual(fonte['fonte'], 'LRCLIB')
        ovh.assert_not_called()

    def test_sem_referencia_transcreve_voz_em_vez_de_usar_youtube_automatico(self):
        def sem_referencia(titulo, artista, duracao, palavras, info):
            return palavras, None
        novo = [{'t0': 1, 't1': 2, 'w': 'Voz'}]
        with patch.object(api, 'corrigir', side_effect=sem_referencia), \
             patch.object(p, 'transcrever_letra', return_value=(novo, 'pt')) as transcrever:
            letra, info, _ = p.obter_letra(np.zeros(200), 10, 'Titulo', 'Artista', lambda *_: None,
                                          'pt', self.guia, 'YouTube · automática · pt')
        self.assertEqual(letra, novo)
        self.assertEqual(info, 'Whisper · pt')
        transcrever.assert_called_once()

    def test_api_corrige_automatica_sem_transcrever_de_novo(self):
        with patch.object(api, 'corrigir', return_value=(self.guia, {'fonte': 'lyrics.ovh'})), \
             patch.object(p, 'transcrever_letra') as transcrever:
            _, info, fonte = p.obter_letra(np.zeros(200), 10, 'Titulo', 'Artista', lambda *_: None,
                                          'pt', self.guia, 'YouTube · automática · pt')
        self.assertEqual(info, 'lyrics.ovh · pt')
        self.assertEqual(fonte['fonte'], 'lyrics.ovh')
        transcrever.assert_not_called()


if __name__ == '__main__':
    unittest.main()
