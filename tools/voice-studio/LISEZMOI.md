# Moteur de voix (mini studio)

Redit une réplique d'une vidéo avec la voix entendue dans cette vidéo, la cale sur les lèvres, puis la rend à AlphoGen.
Tout se passe sur le PC de l'administrateur : gratuit, sans carte graphique. Il faut environ 13 Go de mémoire libre.

- `moteur.py` : copie de la voix (Qwen3-TTS 1.7B, Apache 2.0), calage, contrôle, mélange final
- `relais.py` : vient chercher les demandes sur `/api/voice-worker` et rend les prises ; rien n'est ouvert vers le PC
- `Installer.ps1` : à lancer une fois ; crée la clé sans l'afficher et l'icône « Moteur de voix » du Bureau
- `test_moteur.py` : `python test_moteur.py`

Le moteur Qwen est attendu dans `%USERPROFILE%\qwen-tts` (ou `QWEN_TTS_DIR`), avec `venv`, `model17` et, en option, `model`.
