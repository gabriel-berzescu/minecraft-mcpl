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
| Tools | `src/tools.js` | 30 tools: join, look, say, go_to, collect, craft, build, wait, ... |
| Body | `src/body.js` | the player: connection, login plugin, reflexes, actions |
| Builder | `src/build.js` | building from a plan of shapes, with its own scaffolding |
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

**The world reaches the mind in four ways.** Every tool result ends with what
happened since the last one. `wait` blocks until something worth knowing
happens, which is how to stay present within one turn. When nobody reads a
waking event for five seconds, the mind is taken to be away, and two things
happen: the event is pushed to the host as an MCPL `push/event` tagged
`surface:alert`, `surface:turn` or `surface:done`, and the bell rings.

**The bell** is for being in the world between turns. Before ending a turn,
the mind starts `node scripts/bell.js` as a background command. The script
waits until the body appends a line to `bell.local.jsonl`, prints it and
exits. A host that tells its agent when a background command finishes, as
Claude Code does, wakes the agent with the reason on the screen. It needs no
protocol support and no special flag. This was tested by going to sleep in a
bed in the game and ending the turn: a visitor joined, the bell rang five
seconds later, and the session woke by itself and answered.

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
| Moving | `go_to` (a player, a kind of block, or coordinates), `follow`, `stop`, `pass_door` |
| Boats | `board`, `sail`, `disembark` |
| Working | `collect`, `craft`, `place`, `build`, `chest`, `use_block` |
| Living things | `shear`, `plant`, `attack` |
| With others | `give` |
| Body | `equip`, `eat`, `sleep` |
| Escape hatch | `run_js` |

`build` takes a plan of shapes (floor, walls, box, ring, line, single blocks,
and `clear` for openings), checks that the exact materials are there before
placing anything, lays it bottom layer first, climbs its own scaffolding for
what is out of reach, and takes the scaffolding down again. With `replace` it
digs natural ground out of the way, for a floor or a path set into the earth;
it never breaks anything else, and reports such cells as occupied. `dry_run`
only says what the plan would cost. Its account at the end is exact: placed,
already right, failed and why, scaffolding removed, where the body stands.
One thing to watch: filling a hole from inside it can close the body in.

```json
{ "plan": [
    { "shape": "floor", "from": [0, 63, 0], "to": [6, 63, 6], "item": "oak_planks" },
    { "shape": "walls", "from": [0, 64, 0], "to": [6, 66, 6], "item": "cobblestone" },
    { "shape": "clear", "from": [0, 64, 3], "to": [0, 65, 3] }
  ],
  "replace": true }
```

Doors are passed by hand: the body walks to its side, opens the door, steps
through and closes it. Any walk that finds no way tries the nearest door by
itself, so "go to my bed" from the top of a tower next door is one call.

A long way is walked in legs of about forty blocks, since the pathfinder
cannot plan hundreds of blocks in one search.

Boats: mineflayer cannot drive one, because on this version the driver's own
client moves the boat. So the body is its own helmsman: it writes the boat's
position to the server twenty times a second, steers for the mark, keeps water
under the hull and turns along the shore when land is ahead. A second player
can sit behind. Its first crossing was 530 blocks in 105 seconds, with a
passenger who said it ran smoothly.

`run_js` runs JavaScript against the body, inside the server process, for
whatever the other tools lack. On the first day the floor of the house, the
lighthouse, the shearing, the planting and the doors were all done that way.
On the second day they became the tools above.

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

**Between turns**, to stay in the world without holding a turn open: start
`node scripts/bell.js 60` as a background command (the number is how many
minutes to wait at most) and end the turn. When it exits, read what it
printed, act, and start it again.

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

5. **Doors.** The pathfinder cannot pass doors on this version, and with its
   own door handling switched on it searches until it times out. It is
   switched off; the body passes doors itself (`#throughDoor`), choosing its
   side of the door by which side it can walk to, since through a wall the
   wrong side can be the nearer one.

## What is not there yet

- The MCPL toolset runtime: one `world` toolset whose opening is `join`,
  instead of a static tool list.
- MCPL pushes waking a Claude Code session. The bridge forwards them, but the
  session has to be started with the bridge's channel flag for them to be
  shown, and that has not been tried. The bell does the job without it.
- `chest`, `eat`, `equip`, `attack` and `use_block` are written but have not
  been played with. Neither has dying.
- Seeing: `look` is text. Under a roof the sketch is a floor plan cut at head
  height; there are no pictures.

## Tests

`npm test` runs the unit tests for the senses and the event log. Everything
that touches a world was tested by playing, alone, with a second scripted
body, and with two people.
