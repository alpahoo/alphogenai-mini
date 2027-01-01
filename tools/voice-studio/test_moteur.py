import unittest
import numpy as np
from moteur import SR, en_lettres, extrait, Refus, melanger, lire_demande, mots_differents, regrouper, reperes, simple, niveau, vrai_debut
def M(t): return [(w, i * .5, i * .5 + .4) for i, w in enumerate(t.split())]
BON = {"texte": "Bonjour", "debut": 1, "fin": 3, "modele": {"debut": 0, "fin": 5, "texte": "Salut"}}
class T(unittest.TestCase):
    def test_signes_seuls(self): self.assertEqual(len(regrouper(M("la vidéo ?"))), 2)
    def test_mots_colles(self): self.assertEqual([w[0] for w in regrouper(M("qu 'en est -il peut -on l' IA"))], ["qu'en", "est-il", "peut-on", "l'IA"])
    def test_meme_compte_avec_ou_sans_signe(self): self.assertEqual(len(reperes(regrouper(M("la vidéo?")), regrouper(M("la vidéo ?")))), 2)
    def test_texte_change(self): self.assertEqual([round(b, 1) for _, b in reperes(M("le nouveau style"), M("le style"))], [0, .5])
    def test_accents(self): self.assertEqual(simple("Vidéo,"), "video")
    def test_mots_differents(self):
        self.assertEqual(mots_differents("Qu'en est-il ?", "qu’en est il"), [])
        self.assertEqual(mots_differents("ils upilisent", "ils utilisent"), ["utilisent"])
        self.assertEqual(mots_differents("apprentissage automatiques", "apprentissage automatique"), [])
        self.assertEqual(mots_differents("20 ans, Porte 12, Lumen5", "Vingt ans, porte douze, Lumen cinq"), [])
        self.assertEqual(mots_differents("20 ans", "Trente ans"), ["trente"])
        self.assertEqual([en_lettres(n) for n in (21, 71, 80, 95, 200, 2027)], ["vingt et un", "soixante et onze", "quatre vingt", "quatre vingt quinze", "deux cent", "deux mille vingt sept"])
        self.assertEqual(mots_differents("Il utilise des", "Ils utilisent des"), ["ils utilisent"])
    def test_refus(self):
        lire_demande(BON)
        for k, v in {"texte": " ", "fin": .5, "prises": 9, "version": "x", "langue": "zh", "modele": {"debut": 0, "fin": 1, "texte": "a"}}.items():
            with self.assertRaises(Refus, msg=k): lire_demande({**BON, k: v})
    def test_mot_place_dans_la_pause(self):
        y = np.zeros(SR * 3); y[SR:] = .2; r = niveau(y)
        self.assertAlmostEqual(vrai_debut(r, .7), 1, delta=.02); self.assertEqual(vrai_debut(r, 1.5), 1.5)  # un mot bien place ne bouge pas
        self.assertEqual(vrai_debut(r, .2), .2)  # trop loin du son : le doute reste
    def test_modele_en_morceaux(self):
        o = np.ones(SR * 20); m = {"debut": 0, "fin": 9, "texte": "a b", "morceaux": [(0, 2), (7, 9)]}
        lire_demande({**BON, "modele": m}); self.assertAlmostEqual(len(extrait(o, m)) / SR, 4.15, places=3)
        self.assertAlmostEqual(len(extrait(o, {"debut": 1, "fin": 5})) / SR, 4, places=3)
        with self.assertRaises(Refus): lire_demande({**BON, "modele": {**m, "morceaux": [(0, 1), (7, 8)]}})
    def test_melange(self):
        st = np.full((SR * 4, 2), .2); v = np.full(SR, .1); r = melanger(st, v, 1.1, 1, 2, 0)
        self.assertTrue(np.array_equal(r[:SR], st[:SR]) and np.array_equal(r[2 * SR:], st[2 * SR:]))  # rien ne bouge autour
        self.assertAlmostEqual(r[int(1.5 * SR), 0], .1); self.assertAlmostEqual(r[int(1.05 * SR), 0], 0)
        self.assertAlmostEqual(melanger(st, v, 1.1, 1, 2, -6)[int(1.5 * SR), 0], .1 * 10 ** -.3)
        self.assertEqual(len(melanger(st, v, 3.8, 3.5, 9, 0)), len(st)); self.assertEqual(len(melanger(st, v, -.5, 0, 1, 0)), len(st))
if __name__ == "__main__": unittest.main()
