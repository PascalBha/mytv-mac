# My TV pour Mac et Windows

Lecteur IPTV pour Mac (Xtream Codes et liens M3U), avec le même principe que My TV sur Fire TV :
on entre ses identifiants une fois, puis on a accès au Direct, aux Films, aux Séries et aux Favoris.

## Fonctions
- Connexion Xtream (serveur, utilisateur, mot de passe) ou lien M3U ; un lien « get.php?username=…&password=… » est reconnu comme un compte Xtream.
- Accueil : Reprendre, chaînes récentes, favoris, films et séries ajoutés récemment.
- Direct : catégories à gauche, chaînes au milieu, aperçu vidéo et guide TV (en ce moment / ensuite) à droite.
- Films et Séries : catégories à gauche, jaquettes, fiche complète (résumé, casting, bande-annonce), saisons et épisodes.
- Favoris, recherche instantanée, historique avec reprise là où on s'était arrêté, épisode suivant automatique.
- Direct en HLS puis TS automatiquement si une chaîne reste noire ; « Ouvrir dans VLC » pour les formats que le Mac ne lit pas.
- Listes enregistrées sur le Mac : l'appli s'ouvre tout de suite, puis met à jour les listes.

## Nouveautés 1.7 — secours dans la fenêtre de My TV
- En cas de problème (son AC3/DTS, HEVC, format illisible), le lecteur de secours intégré prend le relais
  dans la fenêtre de My TV, avec les mêmes commandes (il décode avec ffmpeg, le même moteur que VLC).
- La fenêtre VLC ne s'ouvre plus qu'en tout dernier recours (réglage « Jamais » pour ne jamais l'ouvrir).

## Nouveautés 1.6 — VLC en secours automatique
- Réglage par défaut « Automatique » : lecture dans My TV ; dès qu'un problème est détecté (son non décodé,
  format illisible, flux qui ne démarre pas en 8 à 12 s), My TV passe tout seul à VLC, à la même position.
  Marche pour les films, les séries et le direct.
- Réglages › Lecture › Lecteur VLC : Automatique / Toujours (films et séries dans VLC) / Jamais.

## Nouveautés 1.5 — VLC intégré
- VLC (VideoLAN) est inclus dans l'appli, sur Mac et sur Windows : rien à installer.
- Les films et les séries s'ouvrent dans VLC, en plein écran ; il lit tous les formats.
- My TV suit la lecture (reprise là où on s'est arrêté, épisode suivant automatique).
- Réglages › Lecture › Lecteur des films et séries : VLC ou My TV. Le direct reste dans My TV.

## Nouveautés 1.4 — version Windows
- La même appli pour Windows 10 et 11 (64 bits) : installateur My-TV-Setup.exe, ffmpeg inclus.
- Raccourcis avec Ctrl au lieu de ⌘ sur Windows ; « Ouvrir dans VLC » trouve VLC dans Program Files.
- La compilation GitHub fabrique les trois fichiers d'un coup (Mac puce Apple, Mac Intel, Windows).

## Nouveautés 1.3 — contrôle parental (comme sur la Fire TV)
- Code à 4 chiffres pour les catégories adultes (repérées par leur nom : adulte, XXX, +18…), créé au premier accès.
- Tant que le code n'est pas saisi, les contenus adultes sont masqués de « Tous », de la recherche, de l'accueil,
  des favoris et des numéros de chaîne ; le verrou revient au retour à l'accueil.
- Réglages › Contrôle parental : activer / désactiver (code demandé), changer le code (ancien code demandé).

## Nouveautés 1.2
- Lecture de secours : si l'image n'est pas lisible (HEVC 10 bits, Dolby Vision, MPEG-2…), elle est
  réencodée par la puce vidéo du Mac ; le serveur est réinterrogé plusieurs fois s'il refuse d'ouvrir.
- Flèches retour cliquables partout (la barre de titre du Mac ne les bloque plus).
- Réglages › Affichage : afficher l'heure, afficher le débit du direct (barres + Mb/s).
- Plusieurs comptes : ajouter, renommer, utiliser, supprimer ; modifier les identifiants.
- Profil en haut à droite avec votre nom (cliquer pour le changer, changer de compte, se déconnecter).
- « Actualiser maintenant » affiche le pourcentage.
- Clic sur le logo My TV = retour à l'accueil ; « Mes favoris » en tête de l'accueil.

## Son AC3 / DTS (version 1.1)
Le moteur vidéo du Mac ne lit pas le son AC3, E-AC3 ou DTS (fréquent dans les .mkv et sur certaines chaînes).
L'appli contient ffmpeg : les .mkv passent directement par lui, et si une vidéo démarre sans son,
l'appli bascule toute seule sur ffmpeg à la même position. L'image n'est pas réencodée, seul le son est
converti en AAC. ffmpeg est téléchargé pendant la compilation (build/get-ffmpeg.js).

## Commandes
Clavier (comme Netflix sur ordinateur) : Espace = pause, ← → = 10 s (Maj : 1 min), ↑ ↓ = volume ou chaîne (direct),
F = plein écran, M = son, N = épisode suivant, Échap = retour, ⌘F ou / = recherche, ⌘, = réglages.
Pavé numérique : taper le numéro d'une chaîne. Souris : clic, double-clic = plein écran, molette = volume.

## Compilation
GitHub Actions (`.github/workflows/build.yml`) compile l'appli sur un Mac de GitHub et publie deux fichiers dans Releases :
- `My-TV-arm64.dmg` : Mac à puce Apple (M1, M2, M3, M4…)
- `My-TV-x64.dmg` : Mac Intel

L'appli n'est pas signée par Apple (signature « ad hoc ») : à la première ouverture, il faut l'autoriser dans
Réglages Système › Confidentialité et sécurité › « Ouvrir quand même ».
