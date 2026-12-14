# LeBarobiou — Backend API & Collecteur PostgreSQL

Service backend léger (Node.js 22 + Fastify + PostgreSQL + `node-cron`) conçu pour tourner en Docker derrière **Tailscale Funnel** (0 port entrant ouvert sur l'hôte).

## Architecture

- **Base PostgreSQL** (schéma dédié `lebarobiou`) :
  - `lebarobiou.stations` : métadonnées de la station (`lat`, `lon`, `elevation`, `timezone`, `last_synced_at`).
  - `lebarobiou.observations` : source de vérité unique, 1 ligne par créneau 5 minutes UTC (`slot_at`), stockant l'ensemble des métriques Weather Underground.
- **Collecteur CRON** :
  - Toutes les **5 min** : `/v2/pws/observations/current` (données live immédiates).
  - Toutes les **30 min** : `/v2/pws/observations/all/1day` (enrichissement `High`/`Low`/`Avg`/`pressureTrend` + rattrapage des trous < 24 h).
  - Tous les jours à **00h10** (`Europe/Paris`) : `/v2/pws/history/all` sur la veille.
- **API REST (lecture seule)** :
  - `GET /api/current` : dernière observation, métadonnées station et tendances sur 1 h (`trends1h`).
  - `GET /api/series?from=<ISO>&to=<ISO>&step=raw|hour|day|month` : série temporelle agrégée à la volée en SQL + objet `summary` sur la plage.
  - `GET /api/health` : état de la base PostgreSQL et fraîcheur du dernier relevé.

## Déploiement Docker (avec Tailscale Funnel)

1. Copier `.env.example` vers `.env` et renseigner `DB_URI`, `WU_API_KEY`, `WU_STATION_ID` et `TS_AUTHKEY` (pour la première connexion Tailscale).
2. Démarrer les conteneurs :

```bash
docker compose up -d --build
```

3. Vérifier l'état et l'URL Funnel :

```bash
docker compose ps
docker exec barobiou-tailscale tailscale funnel status
```

## Commandes CLI utiles

```bash
# Appliquer les migrations SQL
npm run migrate

# Synchronisation manuelle immédiate (all/1day + current)
npm run sync

# Backfill historique 5 minutes (reprend là où il s'est arrêté)
node src/backfill.js --from=2025-07-19 --delay-ms=2300
```
