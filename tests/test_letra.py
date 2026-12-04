import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "servidor"))
import letra
import processamento


class LetraTest(unittest.TestCase):
    def test_remove_tempos_invalidos_e_sobreposicoes(self):
        p = [{"t0": 1, "t1": 4, "w": "A"}, {"t0": 2, "t1": 5, "w": "B"},
             {"t0": float("nan"), "t1": 3, "w": "X"}, {"t0": -1, "t1": 1, "w": "X"}]
        self.assertEqual(letra.limpar(p, 3), [{"t0": 1, "t1": 2, "w": "A"}, {"t0": 2, "t1": 3, "w": "B"}])

    def test_blocos_nao_cruzam_silencios_nem_perdem_repeticoes(self):
        p = [{"t0": 1, "t1": 2, "w": "la"}, {"t0": 2, "t1": 3, "w": "la"},
             {"t0": 10, "t1": 11, "w": "la"}]
        grupos = letra.blocos(p)
        self.assertEqual(list(map(len, grupos)), [2, 1])
        self.assertEqual([w for g in grupos for w in g], p)

    def test_idioma_legendado(self):
        self.assertEqual(letra.idioma_da_fonte("YouTube · manual · pt-BR"), "pt")
        self.assertEqual(letra.idioma_da_fonte("YouTube · automática · en-orig"), "en")
        self.assertIsNone(letra.idioma_da_fonte("faster-whisper não instalado"))

    def modelo(self, saida):
        m = MagicMock()
        m.feature_extractor.return_value = np.zeros((80, 100), dtype=np.float32)
        m.find_alignment.return_value = [saida]
        return m

    def test_alinha_texto_a_voz_sem_tempos_uniformes(self):
        m = self.modelo([{"word": " Uma", "start": .3, "end": .8, "probability": .9},
                         {"word": " canção", "start": 1.1, "end": 2.9, "probability": .8}])
        p = [{"t0": 1, "t1": 2, "w": "Uma"}, {"t0": 2, "t1": 3, "w": "canção"}]
        with patch("faster_whisper.tokenizer.Tokenizer"), patch("faster_whisper.transcribe.merge_punctuations"):
            resultado, info = letra.alinhar(np.ones(16000 * 5), 16000, p, m, "pt", lambda *_: None)
        self.assertEqual(resultado, [{"t0": .3, "t1": .8, "w": "Uma"}, {"t0": 1.1, "t1": 2.9, "w": "canção"}])
        self.assertEqual(info["aproximados"], 0)

    def test_alinhamento_incompleto_mantem_texto_e_informa_aproximacao(self):
        m = self.modelo([{"word": " Outra", "start": .3, "end": .8, "probability": .9}])
        p = [{"t0": 1, "t1": 2, "w": "Uma"}, {"t0": 2, "t1": 3, "w": "canção"}]
        with patch("faster_whisper.tokenizer.Tokenizer"), patch("faster_whisper.transcribe.merge_punctuations"):
            resultado, info = letra.alinhar(np.ones(16000 * 5), 16000, p, m, "pt", lambda *_: None)
        self.assertEqual(resultado, p)
        self.assertEqual(info["aproximados"], 2)

    def test_modelo_indisponivel_nao_inventa_sincronizacao(self):
        p = [{"t0": 1, "t1": 2, "w": "Uma"}]
        with patch.object(processamento, "_modelo_whisper", side_effect=RuntimeError("offline")):
            resultado, info = processamento.sincronizar_letra(np.ones(300), 100, p, "pt", lambda *_: None)
        self.assertEqual(resultado, p)
        self.assertEqual(info["metodo"], "aproximado")
        self.assertEqual(info["aproximados"], 1)

    def test_refazer_preserva_legenda_original_e_audios(self):
        original = [{"t0": 0, "t1": 1, "w": "Canção"}]
        with tempfile.TemporaryDirectory() as pasta:
            destino = Path(pasta)
            arquivo = destino / "song.json"
            arquivo.write_text(json.dumps({"audio": {"voz": "voz.ogg"}, "letra_original": original,
                                          "letra_info": "YouTube · manual · pt", "notas": [1]}), encoding="utf-8")
            with patch("librosa.load", return_value=(np.ones(200), 100)), \
                 patch.object(processamento, "transcrever_letra") as transcrever, \
                 patch.object(processamento, "sincronizar_letra", return_value=(original, {"aproximados": 0})):
                processamento.gerar_letra(destino, lambda *_: None)
            self.assertFalse(transcrever.called)
            self.assertEqual(json.loads(arquivo.read_text(encoding="utf-8"))["notas"], [1])
            self.assertFalse(arquivo.with_suffix(".tmp").exists())

    def test_transcricao_de_canto_sem_vad_de_fala(self):
        m = MagicMock()
        m.transcribe.return_value = ([], type("Info", (), {"language": "pt"})())
        with patch.object(processamento, "_modelo_whisper", return_value=m), patch.dict(os.environ, {"KARAOKE_LETRAS": "1"}):
            processamento.transcrever_letra(np.ones(16000), 16000, lambda *_: None, "pt")
        opts = m.transcribe.call_args.kwargs
        self.assertFalse(opts["vad_filter"])
        self.assertFalse(opts["condition_on_previous_text"])
        self.assertTrue(opts["word_timestamps"])


if __name__ == "__main__": unittest.main()
