# UCP · Journal des modifications

## 30 décembre 2026 — Synchronisation de la liste des échanges

[Version 19c36ff](https://github.com/cosscoll/UnCoupdePouce/commit/19c36ff4f140ef56c4fb2691e25887e2ea853b68) · [Suite générale](https://github.com/cosscoll/UnCoupdePouce/actions/runs/52791380012) · [Recette PostgreSQL et Chromium](https://github.com/cosscoll/UnCoupdePouce/actions/runs/52791379988)

- La liste des conversations se recharge toutes les 30 secondes au premier plan, au retour sur l’onglet et à la reconnexion. Le bouton « Actualiser les échanges » lance une vérification manuelle. La recherche et le brouillon restent disponibles si le fil reste ouvert et accessible.
- Une liste vide peut recevoir son premier échange. En cas d’erreur réseau, la dernière liste reste visible. Une conversation retirée est fermée au prochain relevé réussi.
- Deux sessions HTTP du même compte retrouvent les mêmes compteurs. Le serveur refuse le jeton CSRF de l’autre session. La déconnexion du second client laisse le premier actif.
- 458 tests Python et 298 tests Node réussis. Les notifications sur téléphones physiques restent à valider. Voir le chapitre 17.16 du cahier des charges.

## 30 décembre 2026 — Alertes personnelles par échange

[Version 599d3e3](https://github.com/cosscoll/UnCoupdePouce/commit/599d3e39131176aace4f666e49f129efecef796a) · [Suite générale](https://github.com/cosscoll/UnCoupdePouce/actions/runs/52789116526) · [Recette PostgreSQL et Chromium](https://github.com/cosscoll/UnCoupdePouce/actions/runs/52789116596)

- Dans Messages, le filtre des alertes non lues se combine avec la recherche. Le compteur concerne les notifications internes de nouveaux messages du compte connecté. L’ouverture du fil ne marque rien comme lu.
- Le bouton du fil applique le changement jusqu’au dernier repère fourni. Une alerte arrivée entre le relevé et le clic reste non lue. Un second clic sur le même relevé ne modifie rien. Aucun accusé de lecture envoyé à l’autre participant.
- Contrôles sur SQLite et PostgreSQL 16 avec trois conversations. Cinq alertes traitées, une nouvelle conservée, deux autres fils inchangés. Vérification des totaux, des droits et du jeton CSRF.
- 458 tests Python et 296 tests Node réussis. La liste complète est rechargée à l’ouverture de Messages. Seul le fil actif actualise ensuite son compteur. Voir le chapitre 17.15 du cahier des charges.

## 29 décembre 2026 — R27 · Lecture et envoi en parallèle

[Version 2cf7a62](https://github.com/cosscoll/UnCoupdePouce/commit/2cf7a624a03cb9cb2e3a3b43d2453b711409dc87) · [Suite générale](https://github.com/cosscoll/UnCoupdePouce/actions/runs/52493883184) · [Recette PostgreSQL et Chromium](https://github.com/cosscoll/UnCoupdePouce/actions/runs/52493883298)

- Un envoi confirmé pendant la lecture de l’historique ou le rafraîchissement automatique déclenche une nouvelle lecture à la fin de la requête en cours si le fil reste actif et accessible. Aucun renvoi automatique. Le texte en cours de saisie reste intact.
- Trois fils de dix messages au départ, dix tours de trois lectures et trois écritures. Les deux participants retrouvent vingt messages dans chaque fil, dans l’ordre et sans doublon. Contrôle du contenu, des auteurs et des curseurs dans les deux sens.
- Sur PostgreSQL 16 isolé, le 95ᵉ percentile atteint 107,7 ms en lecture et 123,5 ms en écriture. Les essais connectés sur réseau mobile et les démarrages à froid restent à mesurer.
- 458 tests Python et 295 tests Node réussis. Les deux parcours Chromium passent au zoom natif de 200 %. Notebook SQLite et cahier des charges actualisés, chapitre 17.14.

## 24 décembre 2026 — R27 · Écritures concurrentes en messagerie

[Version 922dee7](https://github.com/cosscoll/UnCoupdePouce/commit/922dee7fc20e29200b5ac394ba4f5babb006f299) · [Suite générale](https://github.com/cosscoll/UnCoupdePouce/actions/runs/51566092941) · [Recette PostgreSQL et Chromium](https://github.com/cosscoll/UnCoupdePouce/actions/runs/51566092993)

- La recette de messagerie s’exécute après les contrôles de navigation sur le fil initial de 55 messages. Elle couvre SQLite et le service PostgreSQL 16 isolé de GitHub Actions.
- Quatre essais simultanés du même envoi donnent un seul message. Le réemploi de la clé avec un texte différent renvoie 409. Un compte extérieur reçoit 403. Les 20 envois supplémentaires répartis en cinq lots de quatre conservent leurs auteurs et leurs textes malgré des clés communes entre comptes. Vérification des 21 notifications internes, dont 11 pour le professionnel et 10 pour le particulier.
- Sur cette exécution PostgreSQL, p95 de 254,6 ms pour 60 lectures et 81,5 ms pour les 20 écritures indépendantes. La charge mixte et les démarrages à froid restent à mesurer. Aucun changement de comportement de l’interface.
- 458 tests Python et 293 tests Node réussis. Zoom natif à 200 % validé pour les deux profils. Le notebook de reprise utilise directement la recette du dépôt. Voir le chapitre 17.13 du cahier des charges.

## 22 décembre 2026 — R23 · Messagerie et zoom à 200 %

[Version af21ea5](https://github.com/cosscoll/UnCoupdePouce/commit/af21ea530b916f4cf07233153c0752fa2a1d1c37) · [Suite générale](https://github.com/cosscoll/UnCoupdePouce/actions/runs/50833910204) · [Recette PostgreSQL et Chromium](https://github.com/cosscoll/UnCoupdePouce/actions/runs/50833910142)

- « Écrire un message » place le curseur dans la saisie lorsque les réponses sont permises. « Retour aux échanges » retrouve la conversation sélectionnée ou la recherche si elle est masquée.
- La sélection du même fil ouvert conserve le brouillon en mémoire et ramène au titre. Aucune persistance après fermeture de page.
- 458 tests Python et 293 tests Node réussis. Les deux profils passent sur neuf largeurs chacun et au zoom natif Chromium de 200 % avec retour à 100 % sans perte de la saisie.
- Vercel a déployé af21ea5 sur la préproduction privée. L’API de santé et le script refusent les accès anonymes (401). Les essais connectés sur cette instance et les tests sur iPhone et Android physiques restent ouverts. Voir le chapitre 17.12 du cahier des charges.

## 21 décembre 2026 — R23, R27 et R29 · Navigation et restauration

[Version 01ff0b5](https://github.com/cosscoll/UnCoupdePouce/commit/01ff0b53da15c6444aecb108201db9506ef53bac) · [Suite générale](https://github.com/cosscoll/UnCoupdePouce/actions/runs/50818791964) · [Recette PostgreSQL et Chromium](https://github.com/cosscoll/UnCoupdePouce/actions/runs/50817690046)

- Le lien « Aller au contenu » conserve la rubrique et la saisie. Fermeture du menu à la sortie du focus. Retour à la recherche stabilisé et suppression de l’alerte redondante lors d’une vérification de décision.
- Restauration SQLite avec suppression en cascade des données de session. Les nouvelles archives PostgreSQL excluent également les appareils et historiques liés aux sessions. Une ancienne archive avec ces données nécessite une nouvelle sauvegarde de la source.
- 458 tests Python et 292 tests Node réussis sur la révision finale. Contrôles de restauration sur bases temporaires et vérification de la confidentialité des alertes.
- 18 parcours Chromium réussis sur les deux profils. Essai PostgreSQL 16 sur 1 000 projets, 600 candidatures et 2 045 messages. Sur 60 requêtes de résumé, médiane de 79,7 ms et 95e percentile de 161,4 ms. Les résultats concernent le serveur isolé.
- Déploiement Vercel confirmé. Accès privé HTTP 401 hors connexion. Restent les appareils réels, le zoom natif à 200 %, les mesures réseau et la répétition de restauration sur cible dédiée. Cahier des charges V10, chapitres 17.10 et 17.11.

## 21 décembre 2026 — R27 · Projets et brouillons du particulier

[Version 7e731b3](https://github.com/cosscoll/UnCoupdePouce/commit/7e731b3ae75c0ec51538d4e7b4b5ba0e273091b8) · [Préproduction](https://ucp-preproduction.vercel.app)

- Aperçu des trois projets en cours et des trois brouillons les plus récents. Les compteurs et les actions prioritaires incluent les dossiers plus anciens. Examen direct des candidatures en attente depuis les projets affichés.
- Relecture du brouillon à l’ouverture depuis l’accueil avec contrôle du propriétaire et du statut. La liste complète charge les références des photos en une requête groupée.
- Mesure locale SQLite avant compression sur données fictives. Pour 1 000 projets, 649 844 octets pour la liste et 829 pour le résumé. Pour 30 brouillons, 44 624 et 103 octets respectivement.
- 199 tests serveur réussis. Parcours simulés sous Node. Déploiement confirmé par Vercel, HTTP 401 hors connexion. R27 reste ouvert pour PostgreSQL et les essais authentifiés sur appareil. Chapitre 17.9 enregistré.

## 21 décembre 2026 — R27 · Accueil et accès direct aux échanges

[Version fe9e93e](https://github.com/cosscoll/UnCoupdePouce/commit/fe9e93e50caafdfe2f1ee4031b2902ddfa105471) · [Préproduction](https://ucp-preproduction.vercel.app)

- Les deux accueils affichent les trois premiers échanges, leur accès direct et les motifs de suspension. Le résumé conserve les totaux et les raccourcis prioritaires. Les listes complètes gardent leur fonctionnement.
- Mesures SQLite sur 1 000 candidatures et 10 000 messages fictifs. La réponse des candidatures passe de 336 711 à 730 octets et celle des conversations de 228 241 à 958 octets. Les totaux demandent encore un parcours des données autorisées.
- 197 tests serveur réussis. Parcours des deux profils simulés avec Node. Essai local distinct de 60 requêtes avec quatre accès simultanés maximum, médiane 87 ms et 95e percentile 164 ms.
- Révision confirmée sur Vercel. Script et route de santé protégés par HTTP 401. Pas de nouvelle erreur 500 pendant ces contrôles. PostgreSQL, suite jsdom et navigation authentifiée sur appareil restent à vérifier. Chapitre 17.8 enregistré.

## 18 décembre 2026 — R27 · Candidatures et messagerie

[Version 0f8b1bc](https://github.com/cosscoll/UnCoupdePouce/commit/0f8b1bca057ec7c1df2a1e9baa44cb78a5bea138) · [Préproduction](https://ucp-preproduction.vercel.app)

- Affichage par pages de 20 après recherche dans la liste complète. Accès direct à la page d’une candidature ou d’un échange depuis une notification.
- Contrôles de visibilité intégrés aux requêtes de liste. Vérification individuelle maintenue pour lire ou envoyer des messages.
- Sur SQLite avec 1 000 candidatures sélectionnées et 10 000 messages fictifs, les SELECT passent de 2 004 à 4 pour les candidatures et de 2 003 à 3 pour chaque liste de conversations. L’API transmet encore toutes les lignes autorisées.
- 195 tests serveur réussis dont un scénario à quatre requêtes simultanées. Navigation simulée sur 43 lignes. Suite jsdom non exécutée.
- Vercel confirme le déploiement. Une erreur 500 non reproduite reste à surveiller. Le script et la route de santé renvoient 401 hors connexion. R27 reste ouvert pour les mesures PostgreSQL et les essais authentifiés sur appareil. Chapitre 17.7 ajouté.

## 17 décembre 2026 — R27 · Recherche professionnelle et volumétrie

[Version 8ea7f1e](https://github.com/cosscoll/UnCoupdePouce/commit/8ea7f1ec3dbb49c31d96ddfcbf17f7f10c8d36ea) · [Préproduction](https://ucp-preproduction.vercel.app)

- Pages de 20 résultats après filtrage et tri. Retour depuis une fiche sur la page consultée, actualisation explicite, droits revérifiés à chaque requête.
- Accueil allégé à six fiches maximum avec totaux et recommandations. API historique conservée.
- Test local FastAPI et SQLite sur 1 000 annonces fictives. Liste complète de 839 040 octets, première page de 16 982 octets, accueil de 2 701 octets. Les autorisations et totaux impliquent encore un parcours des annonces côté serveur.
- 192 tests serveur et un test de volume réussis. Parcours simulé sur 43 annonces. Déploiement confirmé par Vercel, HTTP 401 hors connexion. Chapitre 17.6 actualisé. R27 reste ouvert pour les mesures simultanées sur PostgreSQL, candidatures et messagerie.

## 17 décembre 2026 — Fiches de recette sur appareil

[Version 0caa068](https://github.com/cosscoll/UnCoupdePouce/commit/0caa06853f71fd780605d7b45de00350df66a311) · [Préproduction](https://ucp-preproduction.vercel.app)

- Guide de test enrichi de six scénarios couvrant R23, R24, R25 et R30. La mesure de la largeur est volontaire.
- Fiches privées, résultat précédent, reprise des essais, suppression avec contrôle de version et export JSON. La table beta_checks est ajoutée au démarrage.
- Les administrateurs voient des totaux filtrables et les navigateurs concernés par les blocages. Le modèle et la version du navigateur restent privés.
- 189 tests serveur distincts réussis (187 généraux et 9 ciblés dont 7 communs). Parcours simulé relié à FastAPI. Déploiement confirmé par Vercel. HTTP 401 hors connexion.
- Cahier des charges actualisé au chapitre 17.5. Les validations sur appareils réels restent ouvertes. Les déclarations des testeurs ne constituent pas une certification.

## 17 décembre 2026 — Suivi de la bêta privée

[Version c695cf4](https://github.com/cosscoll/UnCoupdePouce/commit/c695cf4318fb744379742c1767cfcc12c7e28547) · [Préproduction](https://ucp-preproduction.vercel.app)

- Le Guide de test enregistre quatre résultats par parcours et type d’appareil. Les participants peuvent reprendre une étape ou ouvrir une demande d’assistance préremplie.
- La synthèse administrateur regroupe les résultats actuels et place les blocages en premier. Les étapes non testées et les comptes suspendus sont exclus.
- Chaque résultat est privé, exportable et protégé contre les modifications depuis un onglet périmé. Aucun appareil n’est identifié automatiquement.
- La table beta_trials est créée au démarrage sans modifier les données existantes.

### Vérifications

183 tests serveur réussis dans la suite générale. Les quatre tests ciblés sont passés, dont trois communs à la suite générale. Parcours simulé avec FastAPI, changement d’appareil et agrégation administrateur vérifiés. Vercel a servi la révision attendue derrière la protection privée HTTP 401.

Le chapitre 17.4 du cahier des charges distingue les déclarations des testeurs des preuves techniques. R23, R24 et R30 restent ouverts pour la recette sur appareils réels. La version hébergée n’a pas été inspectée visuellement après authentification.
