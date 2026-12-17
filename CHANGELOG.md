# UCP · Journal des modifications

## 17 décembre 2026 — Suivi de la bêta privée

[Version c695cf4](https://github.com/cosscoll/UnCoupdePouce/commit/c695cf4318fb744379742c1767cfcc12c7e28547) · [Préproduction](https://ucp-preproduction.vercel.app)

- Le Guide de test enregistre quatre résultats par parcours et type d’appareil. Les participants peuvent reprendre une étape ou ouvrir une demande d’assistance préremplie.
- La synthèse administrateur regroupe les résultats actuels et place les blocages en premier. Les étapes non testées et les comptes suspendus sont exclus.
- Chaque résultat est privé, exportable et protégé contre les modifications depuis un onglet périmé. Aucun appareil n’est identifié automatiquement.
- La table beta_trials est créée au démarrage sans modifier les données existantes.

### Vérifications

183 tests serveur réussis dans la suite générale. Les quatre tests ciblés sont passés, dont trois communs à la suite générale. Parcours simulé avec FastAPI, changement d’appareil et agrégation administrateur vérifiés. Vercel a servi la révision attendue derrière la protection privée HTTP 401.

Le chapitre 17.4 du cahier des charges distingue les déclarations des testeurs des preuves techniques. R23, R24 et R30 restent ouverts pour la recette sur appareils réels. La version hébergée n’a pas été inspectée visuellement après authentification.
