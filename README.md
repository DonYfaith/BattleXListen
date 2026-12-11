# BattleXListen 🎧

**Bring your songs. Battle your friends. Let the votes decide.**

## ▶ [Play now: battlexlisten.onrender.com](https://battlexlisten.onrender.com)

> On the free plan the site sleeps when nobody is using it, so the first visit can take about a minute to load.

BattleXListen is a live song-battle tournament you play with friends, each on their own phone or computer.

## How it works

1. **The host creates a room** and sends the link to friends. Play 1v1, 1v1v1v1, or with as many players as you want.
2. **The host picks the rules:** how many songs each player submits, and how many seconds of each song you hear.
3. **Everyone adds their songs**: search by name, or paste a Spotify or YouTube link. Nobody sees anyone else's picks until the battle starts.
4. **The songs are put into a bracket.** Each matchup is two songs head to head.
5. **Only the host controls the music.** Play, pause and jump to any part of the song, and it plays on everyone's device at the same time.
6. **Everyone votes.** The winner gets a winner animation and the loser gets knocked out. A tie is settled by a coin flip.
7. **At the end**, the champion is crowned and the full tournament bracket is shown.

## For developers: run it on your own computer

```bash
npm install
npm start
```

Then open http://localhost:3000 on that computer.

To turn on search by song name, set `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET` from a free app at https://developer.spotify.com/dashboard.

## Built with

- Node.js, Express and Socket.IO for the live rooms
- Spotify and YouTube embed players
- Plain HTML, CSS and JavaScript, with no frameworks

> Spotify plays the full song for players logged in to Spotify in their browser, and a 30-second preview for everyone else. YouTube links also work and always play in full.
