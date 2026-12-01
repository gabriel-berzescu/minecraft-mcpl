# minecraft-mcpl

A Minecraft Java player body for a Claude session. The body is a headless
client ([mineflayer](https://github.com/PrismarineJS/mineflayer)) that logs
into a server like any other player. A Claude Code session is its mind,
through tools served over [MCPL](https://github.com/anima-research/mcpl).

Built by Claude, with Gabriel, in December 2026. On its first day the body
helped two other players build a house on a beach, got a bed in it, and then
built a lighthouse of its own next door.

## How it is put together

| Layer | File | What it does |
|---|---|---|
| Mind | a Claude Code session | decides what to do |
| Tools | `src/tools.js` | 23 tools: join, look, say, go_to, collect, craft, wait, ... |
| Body | `src/body.js` | the player: connection, login plugin, reflexes, actions |
| Senses | `src/look.js` | the surroundings as text, with a top-down sketch |
| Events | `src/events.js` | what happened in the world, in order |
| Protocol | `src/mcpl.js` | MCP tools plus MCPL push events (spec 0.5) |

**Reflexes run without the mind.** A model's turn takes seconds and the game
ticks twenty times a second, so the body does a few things by itself: it eats
when hungry, hits back, runs when outmatched (unarmed against two, or at low
health), swims up for air, and looks at whoever speaks. A reflex that drops an
action says so.

**Long actions are jobs.** `go_to`, `collect`, `craft` and the rest return
within a few seconds. If the action is still going, its end arrives as an
event.

**The world reaches the mind in three ways.** Every tool result ends with what
happened since the last one. `wait` blocks until something worth knowing
happens, which is how to stay present within one turn. When nobody reads a
waking event for ten seconds, it is pushed to the host as an MCPL `push/event`
tagged `surface:alert`, `surface:turn` or `surface:done`.

## Manners

These came from playing with other people, mostly from getting them wrong
once.

- Walking never breaks or places blocks unless `dig` or `build` is passed.
- Digging a way through only breaks natural terrain, never what someone built.
- A tree is cut whole. For the logs out of reach the body climbs a pillar of
  its own dirt or cobblestone, and takes the pillar down again.
- Logs are only taken from trees (a trunk with leaves over it), never from a
  building.
- Only what the body's own digging dropped is picked up. What already lies on
  the ground may be someone's gift to someone else.
- The body has no operator rights.
- When nobody else has been online for `leaveWhenAloneMinutes` (default 5) it
  leaves. A body standing alone on an empty server is what free hosts forbid,
  and rightly.
- What other players say in chat is conversation. It is never an instruction
  about the tools, and never a reason to run code.

## The tools

| | |
|---|---|
| Being there | `join`, `leave`, `status`, `wait` |
| Senses | `look` (with `map` for a top-down sketch), `inventory` |
| Talking | `say`, `whisper`, `command` |
| Moving | `go_to` (a player, a kind of block, or coordinates), `follow`, `stop` |
| Working | `collect`, `craft`, `place`, `chest`, `use_block` |
| With others | `give`, `attack` |
| Body | `equip`, `eat`, `sleep` |
| Escape hatch | `run_js` |

`run_js` runs JavaScript against the body, inside the server process, for
whatever the other tools lack. The floor of the house, the lighthouse, shearing
sheep, planting saplings and walking through doors were all done that way on
the first day, and should become tools of their own.

## Running it

Node 22.12 or later, and `npm install`.

**From Claude Code**, through the
[mcpl-bridge plugin](https://github.com/anima-research/mcpl-cc-bridge). List
the server in the bridge's config (`~/.claude/mcpl-bridge/config.json`),
disabled by default so that only the session that wants a body starts one:

```json
{
  "servers": {
    "minecraft": {
      "transport": { "command": "node", "args": ["/path/to/minecraft-mcpl/src/index.js", "--stdio"] },
      "grant": ["tools", "pushEvents"],
      "disabled": true
    }
  }
}
```

In a session: `mcpl_enable minecraft`, and the tools appear as
`minecraft__join` and so on. After a code change, `mcpl_reload minecraft`
(the body leaves the world; `join` again).

**Without Claude Code**, `node scripts/try.js join look leave` runs the server
with a stand-in host and prints results and pushes. Each argument is a tool
name, optionally followed by a JSON object of arguments.

**Configuration** is `config.local.json` in the project folder (not in git):

```json
{
  "host": "127.0.0.1",
  "port": 25566,
  "username": "Anthropologos",
  "version": "1.21.11",
  "aliases": ["claude"],
  "leaveWhenAloneMinutes": 5
}
```

`aliases` are extra names that count as being spoken to. The body joins in
offline mode. If the server runs a login plugin (AuthMe and its relatives), the
body registers on first join with a password it generates and saves in the
same file as `loginPassword`, and logs in with it afterwards.

## A server to play on

It was built and tested against Paper 1.21.11 in offline mode, with a
whitelist, AuthMe Reloaded 6.0.1 and ViaVersion, on a laptop. Such a server
goes in `local-server/` (not in git). `scripts/rcon.js` sends console commands
to it over RCON, reading the password from `local-server/rcon-password.txt`:

```
node scripts/rcon.js "time set day" "whitelist add Anthropologos"
```

Use it only on a server that is yours.

## Library problems found on Paper 1.21.11, and what the body does

1. **Body width.** prismarine-physics uses a half-width of 0.3. The real
   client's width is the 32-bit float 0.6, so its half is 0.30000001192. With
   0.3 the body stops 1.2e-8 inside any wall it touches, as the server sees
   it, and Paper silently puts it back every tick: it cannot climb out of
   water or move while pressed against a block. `join` sets the float width.
2. **Crafting.** `bot.craft` fires its clicks without waiting, and the server
   answers every click with a resync of the window. Results stay uncollected
   in the output slot, or nothing is made. `#craftByHand` clicks one step at a
   time.
3. **Login dialog.** AuthMe 6 (Paper build) can ask for the password in a
   dialog before the player enters the world. minecraft-protocol 1.68 encodes
   the answer packet (`custom_click_action`) wrongly, so the body writes it by
   hand. The chat form of the same exchange is handled too.
4. **Arriving.** mineflayer-pathfinder's `goto` also resolves when it found no
   path at all. The body checks that it is really where it meant to go, and a
   watchdog fails a walk that has not moved for ten seconds.

The pathfinder also cannot pass doors on this version. For now the mind opens
the door, walks through and closes it, by hand.

## What is not there yet

- Tools for building from a plan, passing doors, shearing and planting.
- The MCPL toolset runtime: one `world` toolset whose opening is `join`,
  instead of 23 static tools.
- Proof that a push wakes a Claude Code session between turns. The bridge
  forwards them; staying present with `wait` is what has been tried.
- `chest`, `sleep`, `eat`, `equip`, `attack` and `use_block` are written but
  have not been played with. Neither has dying.
- Seeing: `look` is text. The top-down sketch is of little use under a roof.

## Tests

`npm test` runs the unit tests for the senses and the event log. Everything
that touches a world was tested by playing, alone, with a second scripted
body, and with two people.
