# Le Barobiou

Dashboard météo (React + Vite + Tailwind + Recharts) en PWA, alimenté par son propre backend Node.js + PostgreSQL (`server/`) qui collecte et historise les relevés de la station Weather Underground.

## Architecture

- **Front-end (`src/`)** : PWA statique déployée sur GitHub Pages, consommant l'API REST personnelle (`GET /api/current` et `GET /api/series`) sans jamais exposer la clé Weather Underground.
- **Back-end (`server/`)** : conteneur Docker Node.js (Fastify + `pg` + `node-cron`) hébergé sur VPS et exposé en HTTPS via Tailscale Funnel (0 port entrant ouvert). Voir [server/README.md](./server/README.md).
- **Base de données** : PostgreSQL dans un schéma dédié `lebarobiou` (`stations` + `observations` en pas de 5 minutes).

## Prérequis
- Node.js 20+ (22 recommandé)

## Variables d'environnement (Front-end)

À définir avant le dev local ou le build :

```bash
export VITE_API_BASE_URL="https://barobiou-api.<tailnet>.ts.net"
```

## Installation & Développement local

```bash
npm install
npm run dev
```

## Build pour production

```bash
npm run build
```

## Structure principale

- `src/App.jsx` — dashboard principal
- `src/api/weather.js` — client API LeBarobiou (`/api/current`, `/api/series`) et calculs soleil/lune (`met.no`)
- `src/api/openMeteo.js` — prévisions et normales saisonnières (Open-Meteo)
- `src/components/` — cartes météo, graphiques Recharts, mosaïque, radar RainViewer, réglages
- `server/` — backend Fastify, migrations PostgreSQL, collecteur CRON WU, script de backfill, `Dockerfile` et `docker-compose.yml` (avec sidecar Tailscale Funnel)
