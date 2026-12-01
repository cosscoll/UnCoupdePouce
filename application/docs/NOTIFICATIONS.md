# Centre de notifications interne

Le centre affiche toutes les notifications ou seulement les non lues, par pages
de 50 entrées ordonnées par identifiant décroissant. « Voir les notifications plus
anciennes » utilise un curseur, sans limiter l'historique aux 100 dernières entrées.
Le total des non lues porte sur tout le compte, même lorsque seule une page est visible.

Chaque notification peut être marquée lue séparément. Répéter cette action ne change
pas sa première date de lecture et ne décrémente pas le compteur une seconde fois.
« Tout marquer comme lu » reste disponible et conserve le filtre choisi. Cette
lecture ne concerne que le destinataire connecté et exige un jeton CSRF valide.

Une panne de pagination conserve les résultats déjà affichés et permet de réessayer
la même page. Les changements de filtre ignorent les réponses tardives d'une ancienne
requête. L'intitulé indique le filtre des résultats effectivement chargés ; aucun
échec n'est présenté comme un historique vide ou un compteur zéro.

La vue d'ensemble professionnelle utilise directement le filtre des non lues pour
son aperçu, y compris lorsque les notifications non lues sont anciennes.
Le chargement et l'actualisation sont explicites : ni polling, ni tâche récurrente,
ni service email/push, ni nouveau stockage navigateur ne sont ajoutés.

Les API conservent leurs champs existants, dont le libellé historique
`channel=LAB_LOCAL_ONLY` pour compatibilité. Il signifie un canal interne de test,
y compris lorsque la base est hébergée ; aucune livraison externe n'est réalisée.
Le curseur est optionnel et le filtre n'élargit jamais le destinataire autorisé.

## Événements de statut

Les changements suivants créent une notification pour le seul compte concerné,
dans la transaction qui modifie son état. Une répétition sans changement d'état
ne crée pas de nouvelle notification. Un nouveau cycle désactivation/réactivation
produit bien de nouveaux événements. L'historique ne représente pas l'état actuel :
celui-ci reste contrôlé par les API de profil et de session.

| Événement | Déclencheur réel | Portée du message |
| --- | --- | --- |
| `profile_test_authorized` | Profil non autorisé → autorisé par l'administrateur | Autorisation de test uniquement, sans certification d'entreprise ou d'assurance |
| `test_access_activated` | Accès de test inactif → actif | Aucun paiement ; toutes les autres conditions du chat restent applicables |
| `profile_test_suspended` | Retrait administratif de droits professionnels précédemment actifs | Autorisation et accès de test désactivés |
| `profile_review_required` | Enregistrement d'un profil qui disposait d'une autorisation ou d'un accès de test | Nouvelle revue et révocation des droits précédents |
| `account_suspended` | Compte non suspendu → suspendu | Sessions révoquées ; notification consultable seulement après levée de suspension et reconnexion |
| `account_restored` | Compte suspendu → non suspendu | Reconnexion nécessaire ; aucune réactivation implicite de droits professionnels |

L'enregistrement initial du profil et ses modifications lorsqu'il est déjà en
attente n'annoncent pas une perte de droits inexistants. Les refus d'autorisation,
les jetons CSRF invalides et les cibles absentes n'émettent aucune alerte.
Si l'insertion d'une notification échoue, les changements d'état, révocations de
sessions et écritures d'audit de cette opération sont annulés ensemble.
Les motifs privés de modération, coordonnées et contenus de conversation ne sont
jamais copiés dans ces messages génériques. Une suspension complète empêche toute
consultation du centre : aucune livraison pendant la suspension n'est revendiquée.

Les événements déjà présents restent : candidature reçue, acceptée, refusée ou
retirée, projet clôturé, nouveau message, réponse au support et au signalement.
Les nouveaux statuts ne créent ni email, ni push, ni tâche planifiée.

| Événement existant | Déclencheur | Destinataire | Objet `entity_id` |
| --- | --- | --- | --- |
| `new_application` | Candidature individuelle ou liée créée | Propriétaire du projet | Candidature |
| `application_accepted` | Sélection d'une candidature | Compte professionnel candidat | Candidature |
| `application_rejected` | Refus explicite ou autre candidature sélectionnée selon la règle de test existante | Compte professionnel candidat | Candidature |
| `application_withdrawn` | Retrait par le professionnel | Propriétaire du projet | Candidature |
| `project_closed` | Clôture d'un projet ayant une candidature en attente ou acceptée | Comptes professionnels concernés | Projet |
| `new_message` | Nouveau message inséré, hors réessai idempotent | Autre participant à la conversation | Candidature / conversation |
| `support_resolved` | Réponse administrative à une demande d'assistance ouverte | Auteur de la demande | Demande d'assistance |
| `report_resolved` | Réponse administrative à un signalement ouvert | Auteur du signalement | Signalement |

Pour les six statuts, `entity_id` identifie le compte affecté. Les identifiants ne
sont pas des liens d'accès et ne dispensent jamais du contrôle d'autorisation de
l'objet. L'alerte devient disponible après validation de la transaction, à la
prochaine consultation explicite du centre ; aucun délai de livraison externe
n'est promis. Aucun réglage de désactivation sélective n'est ajouté à ce stade.

Les emails transactionnels, notifications système sur téléphone, liens directs
vers chaque objet et politique de conservation définitive restent à réaliser.
La pagination n'est pas une preuve de rendu ou d'accessibilité sur appareil réel.

## Profils liés d’entreprise — 3 novembre 2026

La désactivation notifie le gestionnaire (`linked_profile_paused`), les demandeurs
des candidatures en attente retirées (`application_withdrawn`) et ceux des sélections
sur projets non clôturés (`linked_conversation_paused`). La réactivation crée
`linked_profile_resumed` pour le gestionnaire et `linked_conversation_changed` pour
ces demandeurs, sans promettre une ouverture du chat. Les retraits restent acquis.

Ces alertes génériques partagent la transaction du changement d'état et de l'audit ;
les refus et répétitions sans changement ne créent aucune alerte. Elles n'ajoutent
ni email, ni push, ni tâche récurrente. Voir [effets et limites](ENTREPRISE_EFFETS.md).


## Pause et réouverture des candidatures — 3 novembre

Ces deux événements sont développés et testés ; la livraison du lot reste bloquée par la limite Vercel.

`project_intake_paused` et `project_intake_resumed` ciblent les professionnels dont
la candidature est en attente ou sélectionnée, une seule fois par compte pour
chaque transition. `entity_id` désigne le projet. Les messages internes expliquent
que la candidature garde son état et que les échanges restent soumis aux droits
en cours. Le changement, les notices et le journal partagent une transaction ;
un doublon ou une révision périmée ne produit aucune notice. Voir
[PAUSE_CANDIDATURES.md](PAUSE_CANDIDATURES.md).

## Tri par sujet

Dans les deux espaces, le sujet peut être combiné avec le filtre « Non lues ».
Le centre distingue les chantiers et candidatures, la messagerie, l’assistance et
le compte. Le compteur affiche le total du compte et les non lues du sujet,
y compris celles des pages précédentes.

Pour un sujet sélectionné, la lecture groupée concerne toutes ses notifications
jusqu’au premier identifiant de la page la plus récente chargée. Les alertes
arrivées depuis et les autres sujets restent à lire. Une actualisation permet
de voir les nouveaux éléments. Sans sujet, la commande historique « Tout
marquer comme lu » continue de concerner tout le compte.
