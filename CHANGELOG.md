# UCP · Journal des modifications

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
