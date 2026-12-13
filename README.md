# Ladu: the card game, in your browser

A 4-player, 2-team trump card game. One laptop runs the game, and everyone plays on their phone through the browser. No app install needed.

## Run it (first time)

1. Install **Node.js** (the LTS version) from https://nodejs.org
2. Unzip this folder, open a terminal in it (on Windows: open the folder, type `cmd` in the address bar, press Enter).
3. Run:
   ```
   npm install
   npm start
   ```
4. The terminal prints two addresses:
   - `http://localhost:3000`: open this on the laptop itself
   - `http://192.168.x.x:3000`: give this to friends on the **same Wi-Fi**
5. One person taps **Create room** and shares the 4-letter code (or the link with `?room=CODE`). The others tap **Join**.
6. When all 4 seats are full, tap **Start game**.

**If friends can't connect:** Windows may ask to allow Node.js through the firewall the first time. Click **Allow** for private networks. Everyone must be on the same Wi-Fi, and phone hotspots work too.

Stop the server with `Ctrl + C`.

## Rules in this version

- 32 cards (A K Q J 10 9 8 7 in each of 4 suits), 4 players. Partners sit opposite each other: seats 1 & 3 are **Team A**, seats 2 & 4 are **Team B**.
- Everyone gets 4 cards. The **trump picker** looks at their 4 cards and chooses the trump (hukum).
  - If they can't decide, they pick one of their next 4 cards face-down, and its suit becomes trump.
  - They get **2 minutes**. If time runs out, a face-down card is picked for them.
- Then everyone gets their other 4 cards (8 each), and 8 hands are played.
- The trump picker's team must make **5 hands**, and the other team must make **4**. Since 5 + 4 = 9 but only 8 hands exist, exactly one team wins each round.
- You must play the same suit as the first card if you have it. If you don't, you may play **any** card (trump or not).
- The round stops as soon as one team reaches its target (the rest can't change the result).
- Highest trump wins the hand; if no trump, highest card of the led suit wins. The winner leads the next hand.
- **Who picks trump:** random in round 1, then it passes to the player on the left (which is always the other team).
- **Who leads first:** the trump picker. *(Assumption, change in `game.js` → `leader` if your version differs.)*

### Points
32 points = 1 **Ladu**. The scoreboard shows e.g. "1 Ladu + 8 pts".

Only one team carries points at a time.
- Nobody has points → the losing team gets **+8**.
- The team carrying points loses again → **+8** more.
- The team carrying points wins → **−4**.

Example: A wins round 1 → B has 8. B wins → B has 4. B wins → level. A then loses → A has 8.

## Calling LADU

Right after the first 4 cards are dealt, everyone gets **15 seconds** to call Ladu (or Pass). Trump picking starts after that.

- Call it when you're sure your 4 cards win **all 4 hands**.
- **No trump** in a Ladu. If someone can't follow suit, their card just loses.
- Your **partner sits out**: it's you against both opponents, 3 cards per hand.
- After you call, **only you** see your partner's 4 cards (face up at the top), so you know which cards the opponents can't have. Nobody else sees them.
- You **lead every hand**. The Ladu ends the moment you lose a hand.
- Bet any number of Ladus, from 1 up to **4,503,599,627,370,495** (half of the largest whole number JavaScript can count exactly).
- **Win:** your team sheds the bet. Anything left over goes to the other team. *You carry 1 Ladu, bet 4 and win → the other team carries 3.*
- **Lose:** your team gets **double** the bet. *You carry 1 Ladu, bet 4 and lose → you carry 9.*
- After a Ladu the round is over. The cards are reshuffled, and the trump picker passes left as usual.
- Not yet: over-bidding (another player outbidding your Ladu).

Bots call Ladu only with an unbeatable hand (like A + A + A + A, or A K of one suit + 2 aces), and they bet 1.

## Project layout

| File | What it does |
|---|---|
| `game.js` | All the rules (dealing, legal moves, who wins a hand, scoring). Change rules here. |
| `server.js` | Rooms, seats, timers, and sending each player only their own cards. |
| `public/index.html` | Everything players see: home, lobby, table, trump picker. |
| `bot.js` | Computer players. Tap **+ Add bot player** in the lobby to fill empty seats. |
| `test/` | `npm test` checks the rules and plays full rounds, including with bots. |

Settings you can change when starting: `PORT=4000 npm start`, and `TRUMP_TIME_MS=60000` for a 1-minute trump timer.

## Playing from different places (later)

This runs on your Wi-Fi only. To play with friends elsewhere, the same code can be put on a host like Render or Railway. No code changes are needed, just deployment.
