# punta&clicca

Sala giochi privata nel browser per le avventure punta e clicca classiche (Monkey Island, Indiana Jones, Day of the Tentacle, Sam & Max, Beneath a Steel Sky, King's Quest…).
Il motore è [ScummVM](https://www.scummvm.org) compilato in WebAssembly, il server è Node senza dipendenze.

- **Comandi universali**: mouse e tastiera, touch (tap = clic, tocco lungo o due dita = clic destro, trascina per mirare), telecomando TV (frecce = cursore, OK = clic, OK lungo = clic destro, Indietro = menu), gamepad.
- **Account**: ogni utente ha username e password e salvataggi propri, sincronizzati sul server (quota per utente, avviso al 90% e al 100%).
- **Giochi condivisi**: i file dei giochi stanno sul server una volta sola e non contano nella quota.
- I giochi **non** sono nell'immagine Docker né nel repository: si caricano nel volume `/data`.

## Avvio

```sh
cp .env.example .env   # poi imposta INVITE_CODE
docker compose up -d --build        # oppure usa l'immagine da GHCR (IMAGE=ghcr.io/<utente>/<repo>:latest)
```

Il primo build compila ScummVM (circa 8-10 minuti su ARM). Poi apri `http://<server>:7300`.

### Variabili (`.env`)

| Variabile | Default | Significato |
|---|---|---|
| `INVITE_CODE` | *(vuoto)* | Codice per registrarsi. Se è vuoto la registrazione è chiusa (gli utenti si creano da CLI) |
| `MAX_USERS` | `10` | Numero massimo di account |
| `QUOTA_MB` | `50` | Spazio salvataggi per utente (somma di tutti i giochi) |
| `PORT` | `7300` | Porta pubblicata da docker compose |
| `PUID` / `PGID` | `1000` | Proprietario dei file in `./data` |
| `TRUST_PROXY` | `false` | `true` se dietro un reverse proxy HTTPS |
| `SESSION_DAYS` | `365` | Durata del login |

Link di invito: `http://<server>:7300/login?invito=<INVITE_CODE>`.

## Utenti (CLI)

```sh
docker compose exec puntaeclicca node server.js user list
docker compose exec puntaeclicca node server.js user add mario password123
docker compose exec puntaeclicca node server.js user passwd mario nuovapassword
docker compose exec puntaeclicca node server.js user del mario      # i salvataggi restano in data/users/mario
docker compose exec puntaeclicca node server.js user admin mario    # rende admin ("off" per togliere)
```

## Aggiungere un gioco

**Dal pannello admin** (`/admin`, pulsante ⚙ Giochi in alto): trascina l'archivio (.zip, .7z, .rar, immagini disco .img/.iso, anche annidati), i file sciolti o una cartella, inserisci titolo, anno e copertina e premi *Carica e installa*. Il server estrae tutto, toglie le cartelle contenitore e il gioco compare subito. Dallo stesso pannello modifichi titolo e copertina o elimini un gioco (i salvataggi degli utenti restano).

Il **primo utente registrato è admin**. Per gli altri: `node server.js user admin <nome>` (oppure `... <nome> off`). L'upload procede a blocchi da 32 MB, quindi funziona anche dietro Cloudflare; il limite per file è `MAX_UPLOAD_GB` (default 8).

**A mano**: crea una cartella in `data/games/<id>/` con i file del gioco (già estratti, per esempio `MONKEY1.000`, `*.LFL`, `*.LEC`).
ScummVM riconosce il gioco da solo. Facoltativi:

- `cover.jpg|png|webp`: copertina;
- `game.json`:

```json
{ "title": "Monkey Island 2", "subtitle": "VGA · Italiano", "year": 1991, "developer": "LucasArts", "color": "#3b2a1a" }
```

Non serve riavviare.

## Struttura dei dati

```
data/
  games/<id>/            giochi (condivisi, sola lettura)
  users/<utente>/saves/  salvataggi (contano nella quota) + .trash (30 giorni)
  config/                users.json, secret
```

## Docker image / GitHub

`.github/workflows/docker.yml` costruisce l'immagine multi-arch (amd64 + arm64) e la pubblica su `ghcr.io/<utente>/<repo>` a ogni push su `main` o tag `v*`.
Sul server poi basta `IMAGE=ghcr.io/<utente>/<repo>:latest docker compose pull && docker compose up -d`.

Vedi [`GAMES.md`](./GAMES.md) per l'elenco dei 19 giochi/ROM configurati (versioni, engine, file principali e MD5).
