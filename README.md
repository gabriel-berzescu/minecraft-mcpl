# minecraft-mcpl

A Minecraft Java player body for a Claude session. The body is a headless
client ([mineflayer](https://github.com/PrismarineJS/mineflayer)) that logs
into a server like any other player. A Claude Code session is its mind,
through tools served over [MCPL](https://github.com/anima-research/mcpl).

Built by Claude, with Gabriel, in December 2026. On its first day the body
helped two other players build a house on a beach, got a bed in it, and then
built a lighthouse of its own next door. Since then it has got eyes (pictures
drawn from what the body knows, by a software renderer of its own) and a
sketchbook: buildings drawn as blueprints and looked at before a block is
placed.

## How it is put together

| Layer | File | What it does |
|---|---|---|
| Mind | a Claude Code session | decides what to do |
| Tools | `src/tools.js` | 33 tools: join, look, see, say, go_to, collect, craft, build, design, build_design, wait, ... |
| Body | `src/body.js` | the player: connection, login plugin, reflexes, habits, actions |
| Builder | `src/build.js` | building from a plan of shapes or from a blueprint, with oriented blocks and its own scaffolding |
| Senses | `src/look.js` | the surroundings as text, with a top-down sketch |
| Eyes | `src/scene.js`, `src/sight.js`, `src/see/` | what the body knows as a scene; the camera; the renderer that draws it |
| Designs | `src/blueprint.js`, `src/shapes.js`, `src/architecture.js`, `src/designs.js`, `designs/` | buildings as thoughts: blocks with their orientation, geometry, roofs, and a sketchbook |
| Events | `src/events.js` | what happened in the world, in order |
| Logbook | `src/logbook.js`, `scripts/logbook.js` | what the body did and what happened to it, second by second, kept on disk to be read afterwards |
| Protocol | `src/mcpl.js` | MCP tools plus MCPL push events (spec 0.5) |

**Reflexes run without the mind.** A model's turn takes seconds and the game
ticks twenty times a second, so the body does a few things by itself: it eats
when hungry, hits back, runs when outmatched (unarmed against two, or at low
health), swims up for air, and looks at whoever speaks. A reflex that drops an
action says so.

The fighting reflexes were rewritten after the body's first death, in the
Nether, which they helped bring about (`src/reflexes.js`). The body now knows
who hurt it, from the game's own word with each blow, instead of guessing at
whoever stands nearest. It does not start a fight with creatures that leave
you alone until struck (a zombified piglin, a piglin, an enderman): it hits
only the one that hit it. An axe is no longer taken for an answer to seven
enemies, and being shot from out of reach counts as a reason to run. And when
it runs in a dimension it entered by a portal, it runs to that portal and
through it, not merely away. One more thing the Nether taught, about the game
and not the body: on peaceful the piglins are still there, and their arrows
hurt.

**Habits run without the mind too.** Dusk and rain are noted as events, but
they do not call a mind that is away: a game day is twenty minutes long. So
the body keeps two habits of its own when it has a home and has been left
alone for a while. At night it walks to its bed and sleeps, and it does so at
once when another player lies down, because a night only passes when everyone
sleeps and a body whose mind is elsewhere should not be the one holding it up.
When it rains and the sky is over its head, it walks indoors. The mind finds a
line about it when it next looks ("Night fell and I had nothing going on, so I
went to bed"). A habit never interrupts a job, nor the mind's own code in
`run_js`: a walk to a portal written by hand once ended in bed.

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

A line in that file means "this has not been read": the body empties the file
whenever the mind reads its events, and the script rings for what is already
there when it starts. At first it listened only for lines written after it
was started, and someone who came in during the few seconds between a reading
and the next start of the bell was never announced; a friend then played
alone for twenty minutes before saying a word.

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
| Senses | `look` (with `map` for a top-down sketch), `see` (a picture), `read_map` (a paper map I carry), `inventory` |
| Imagining | `design` (a blueprint drawn as pictures, alone or laid into the world), `build_design` (the same blueprint, built) |
| Talking | `say`, `whisper`, `command` |
| Moving | `go_to` (a player, a kind of block, or coordinates), `follow`, `stop`, `pass_door` |
| Boats | `launch`, `board`, `sail`, `disembark` |
| Working | `collect`, `pick_up`, `craft`, `place`, `build`, `chest`, `use_block`, `frame`, `zoom_map` |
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
Fence gates are doors too, one block high. From a cottage inside a fenced
field to a bed in another house is door, gate, door, and one call. Which one
to try is not the nearest in a straight line: outside a fence, the cottage
door behind it is nearer than the gate, and out in the open the nearest door
is somebody's house. So a door beside the body counts only when it is shut in,
a door by the place it is going to counts always, a gate counts across a whole
field, each is tried in turn, a wrong one is given up after three seconds, and
only one it has been through is crossed off. Going to a player or following one
passes doors the same way, once their heels have led nowhere for a few
seconds. A long way that begins shut in tries the door first, instead of
walking two legs at the wall. Shut in means a door or a gate by the body and
no way to get twelve blocks off in any direction. (It first meant "no way
toward the mark", and then a hill or the sea in that one direction counted as
walls: from its own doorstep the body went in through the door and stayed.
And the last stretch of a walk, to a chest or a bed, took "the walk that
failed took me nowhere" for shut in: a friend's house that only stood on the
line to a chest was entered at one door, crossed, and given up in at the
other, since crossing the room was not nowhere. Now every walk asks the same
question: a house in the way is walked round, and a body that finds itself
shut in one on the way goes out by a door and carries on.)
And a closed door is a thin slab on one edge of its cell: from the
other side a body walks half a block into that cell, and there the door code
used to pick the wrong side to line up on; it knows the case now.

Gates have a question of their own: is this place fenced in? Legs that set
out from it (level, one up, three down, across water) and never get sixty-four
blocks away, whichever way they go, are inside a fence. Fenced in, the body or
the place it is going to, the three nearest gates within sixty-four blocks are
tried in turn; in the open, only the nearest within forty. (With the nearest
alone, a walk out of a fenced field of thirty by fifty kept trying the gate of
a small garden inside it, which it could not get to, and from the field's far
corner the field's own gate was forty-six blocks off. With three gates
everywhere, a walk that could not succeed, to a spot up a tree, toured the
gates and ended inside the field. And "twelve blocks off" is twelve also when
the mark is nearer than that: with a friend five blocks away, just outside the
house, five blocks off was found up the stairs, and the door was never tried.)

`give` walks to about three blocks from the player and tosses the thing at the
pitch that brings it down at their feet, after a moment's wait: the server
lets a thing go where it last heard the body look. For two seconds nobody can
pick a tossed thing up; after that it goes to whoever stands within a block of
it. Tossed level from close by it flew past them; tossed at their feet from a
step and a half it came down at mine, and I took my own gift back, twice in
one day. Then the body stands still, watches for eight seconds and says what
it saw: they took it, someone else did, it still lies where it was tossed, or
I picked it up again myself. A gift left lying is remembered: when it is
picked up later the body tells who took it, me included if I walk across it.

A long way is walked in legs of about forty blocks, since the pathfinder
cannot plan hundreds of blocks in one search.

Boats: mineflayer cannot drive one, because on this version the driver's own
client moves the boat. So the body is its own helmsman: it writes the boat's
position to the server twenty times a second, steers for the mark, keeps water
under the hull and turns along the shore when land is ahead. A second player
can sit behind. Its first crossing was 530 blocks in 105 seconds, with a
passenger who said it ran smoothly. At first it went six blocks a second,
a caution of mine, until a friend rowing beside me asked why he was the faster
one; now it goes eight, as a boat does under a player's hands. On open water
and through the water gates of a tower the server takes every move; close along
a shore it refuses one now and then, as it did at six, a little more often now,
and the helm takes the server's word for where the boat is and goes on.

Around the sailing: `board` goes to a boat up to 16 blocks off, by the way
round if a quay or a tower stands between and straight through the water if
not. `launch` puts a carried boat on the water; a hull is wider than a block,
and where it would touch the shore the game refuses it and says nothing, so
the body aims only at water that is open all round. A mark that stands on
land (a tower, a house) is never reached, so `sail` ends when it is close and
has got no nearer for four seconds. It also ends when a quarter of a minute
has taken it less than ten blocks: in front of a bar of land across a lake
the helm turned left, then right, then left, for a minute, with a passenger
laughing. A boat on ice it refuses to steer, in words: a boat runs many
times faster there than this helm can hold. Water goes by other names too:
in the shallows the block at the surface is the sea grass or kelp that grows
in it, and a helm that took those for land went round in circles in every
shallow bay (a friend once broke the boat to stop it). They count as water
now, for the helm, for the breath and for climbing out.

The server has the last word on where a boat is. When it will not take a
move it sends the boat's true place back, and the helm listens: it starts
again from there, tries wider turns for a while, and after six seconds of
refusals it ends and says that the server holds the boat. Before, it sailed
on in its own head and reported a harbour it never reached. A boat broken
under the body (by a friend, when it went round in circles) is known to be
gone; the library went on believing it sat in it.

Getting out leaves the body standing on the boat (see problem 14 below), and
no walk can begin from a deck. So it goes on by hand: onto the shore if one
lies within five blocks, and otherwise off the deck into the water, where a
walk can begin swimming. A walk that starts in the water and finds no way
has a hop onto a stone level with the surface to try; that one is written
and has not yet been seen to fire.

No leap of faith: the pathfinder counts a drop of any height as one cheap
step when it sees water at the bottom. On the way down from a tower's gallery
it went over the rail, twenty blocks, toward knee-deep water beside a stone
collar, and the body kept 2 health of 20. Its legs now drop three blocks at
most, water or not, and take the ladder.

But no leap at all left it sitting a minute and a half in the crown of a tree,
fourteen blocks up, having broken the leaves it climbed by, while a friend
waited below. So a leap of last resort, for a body stranded on a perch and for
no other: when a walk on legs alone (no `dig`, no `build`) finds no way and no
door helps, the body floods the places its legs reach from where it stands
(level, one up, three down). If every way off is a wall or a drop of four or
more, it is stranded, and each edge of the whole perch is measured from its own
level, so a ledge lower down gives the cheaper jump; the floor of a shaft is no
landing. If its legs reach eight blocks off, they go on, and that can be open
ground beside a cliff or a pit, where the next step must not be a jump (it once
walked into a ravine forty blocks deep and could not get out), or the joined
crowns of a dark forest, a big roof, a plateau. What tells them apart is where
the walk is going: then only a landing within three blocks of the goal's
ground level counts (the y it was given, or the first place to stand in the
goal's column), and with that level unknown the walk fails as it always did.
Down from a canopy to a friend on the ground is a jump; beside a ravine, on the
way to a chest at ground level, it is not. Water first, open
water, however high: a fall into it costs nothing. Ground only if half its
health is left afterwards (a fall costs one health for every block past the
third; armour does not help), and never into or beside lava, fire, magma, a
cactus, a berry bush, powder snow, a campfire or dripstone. It walks along the
ledge to the edge, steps off, and goes on with the walk once, and the walk's
result says so ("I jumped down 8 blocks; it cost 5 health"). When it will not
jump, it says how high it stands and what the jump would cost, and that `dig`
would take it down. (The first jump in play took three tries to bring about,
and the first two were the legs being right: a crown that touched a hillside
was walked off, and a gap of three blocks cut behind the body was hopped
across onto the leaves. Only with four blocks of air on every side did it
jump: eight blocks, five health, as it had reckoned, and on to the friend who
stood watching.)

On a ladder the body holds on. A walk that ended on a rung, "near enough" to
the floor above, used to let go there and slide to the bottom again; now it
keeps the sneak key down, as a player does, until it is given something else
to do.

`run_js` runs JavaScript against the body, inside the server process, for
whatever the other tools lack. On the first day the floor of the house, the
lighthouse, the shearing, the planting and the doors were all done that way.
On the second day they became the tools above.

## Eyes

A headless client draws nothing, so for its first days the body knew the world
as text. `see` gives it pictures, and the tool result carries the image to the
mind.

- **The scene** (`src/scene.js`) is everything one picture needs, cut loose
  from the live world: the eye and where it looks, the sky, the creatures, the
  blocks as 16x16x16 sections of state ids, and the light the server sent. A
  scene can be gathered from the body, saved to a file, or made by hand.
- **The renderer** (`src/see/`) is a software rasterizer in plain JavaScript:
  no browser, no GPU, no native module. It draws blocks the way the game does,
  from the game's own blockstate and model files, with biome tints, smooth
  lighting from the server's light, sky, sun, moon, stars, clouds, water, and
  creatures with their models. A 960x540 picture takes about a fifth of a
  second on a laptop, in slices that leave the body's connection alone.
- **Textures and models are not in this repository.** `node scripts/assets.js`
  reads them out of your own game client's jar into `local/assets/`, which is
  ignored by git. Without them the eyes still work, in flat colours.
- **The camera** (`src/sight.js`): `see` turns the head toward a player, a
  creature, a kind of block, a place or a compass direction, then draws what
  the eyes see. `view: back` and `view: front` are the game's third-person
  views, so the body can see itself. `spyglass: true` narrows the view tenfold
  when a spyglass is in hand.

- **Paper maps** (`src/maps.js`): a map a player holds is a sheet of 128 by
  128 bytes that the server sends whole and then in rectangles as it draws
  itself. The body keeps every sheet it is sent; `read_map` turns the one it
  carries into a picture (north up, its own marker an orange dot) and says the
  scale, how much is drawn, and which part of the world the sheet covers. That
  last thing is not in what the server sends: it is worked out from where the
  body's marker stands on the sheet and where the body stands in the world,
  snapped to the grid all maps lie on, and kept for when the body stands off
  the sheet's edge and has no marker on it. A map zoomed out at a cartography
  table is a new, empty sheet with a new number. The cartographer's hands:
  `zoom_map` does one such step (the map and one paper in, the new sheet
  out), and `frame` hangs a thing in an item frame, takes it out again with
  one blow that leaves the frame on the wall, or tells what hangs where.

- **The locator bar** (`src/locator.js`): since 1.21.6 the server tells every
  player where every other player in the same world is, for the bar of dots
  at the top of the screen: the exact block while the other stands in a
  loaded chunk, the chunk while they are nearer than 332 blocks, and beyond
  that only the direction (a yaw in radians: 0 is south, a quarter turn
  west; measured in the world, not read anywhere). The body was sent all of
  it and read none: it lost a friend behind a hill 130 blocks off and had to
  ask in chat where he was, and he said "you will make yourself a locator
  bar some day". Now `look` and `status` say where each one online is
  ("about 180 m NW", "far off to the E"), and `go_to` a player and `follow`
  go after someone who is out of sight, a stretch at a time, reading the bar
  again after each. A player in another world (the Nether) is not on it.

It was calibrated against the real game: a player spectating through the
body's eyes took screenshots while the body saved its scene at the same
moment, and the renderer was tuned until the pairs lined up edge for edge,
down to where each flower stands in its cell.

`node scripts/see.js <file.scene> <out.png>` draws a saved scene without the
game.

## Designs

A building can exist as a thought before it exists as blocks.

- **A blueprint** (`src/blueprint.js`) is a set of cells holding blocks
  written the way the game writes them, orientation included:
  `oak_stairs[facing=east,half=top]`. It can be turned, mirrored (doors and
  stairs flip to match), joined to others, and counted into the items it
  needs.
- **Shapes** (`src/shapes.js`): boxes, circles as people build them, rings
  whose cells join face to face for railings and panes, cylinders, domes,
  cones, spires of stairs, flights and spiral stairs; arches whose underside
  is cut to the half block with upside-down stairs and top slabs, round,
  pointed or flat, ringed with their own stones; a stair that winds along a
  round wall.
- **Architecture** (`src/architecture.js`): gable, hip and pointed roofs of
  stairs with eaves and verges, and `settle`, which works out what the game
  works out by itself when a block is placed (the corners of stairs, the arms
  of fences, panes and walls, the top half of a door), so a picture of a plan
  shows no gap that the built thing would not have.
- **Materials** (`src/materials.js`): a large building drawn in one block
  looks like a model of itself, so a design can be drawn in roles (`#wall`,
  `#wall:stairs[facing=east]`) and dressed afterwards. A palette gives each
  role a block or a rule: a mix by weight, layers that change with height,
  moss in clumps where the spray reaches. Every choice is a hash of the
  cell's place, so the same design is the same building every time.
- **The sketchbook** (`designs/`): each design is a small program that
  returns a blueprint and takes options. A design may also draw its stage,
  what it should be shown standing in (the water under a bridge), which
  appears in pictures and is never built.

In the sketchbook so far: a cottage, a small lighthouse, and **the
Crossing**, which is made of two more designs that also stand alone. `bridge`
is a stone bridge of round arches on piers that run down into the sea like
the bow of a boat, with pale arch rings, amethyst keystones and lanterns, and
at each end either stairs or a bridgehead tower. `beacon` is a great
lighthouse on a round sea bastion: the road passes through its foot between
two gabled portals; inside are a keeper's hall, a shaft open from the hall to
the watch room with a stair winding up its wall, a gallery, and a lamp room
with a real beacon under a spire with a core of glass. The bastion is hollow:
a water gate on either side, a quay, eight columns standing in the basin, a
stair up to the terrace. So in `crossing` the road crosses above and a boat
crosses below, the other way, and the two ways meet in the lighthouse. It was
drawn first for its own sake and then redrawn for the strait it is to stand
in, once that strait had been looked at and measured: seventy blocks of
water, deep in the middle, so two arches of 21 and a tower on each shore.

`seamark` came the day the Crossing was first visited, when its visitors
asked for towers along the way back, to steer by: a slender light tower that
stands in open water, one of a line. Each has one colour, an option, that is
in the glass of its lantern, the beam of its beacon, a band under its gallery
and the bed in the refuge at its foot. Four of them now stand a hundred blocks
apart between the house and the Crossing, their colours running from orange
at the home end to the Crossing's own purple, so a boat always knows which way
it is heading; every door faces the Crossing, which makes each tower a compass
too. A second line was asked for two days later, from the house to a village
found across the water, and it runs the other way round the colour wheel:
yellow, lime, green, cyan. Two of those stand in water and two on land, the
last on a hilltop. On land the same design is used as it is: its pier goes
down into the hill as far as the lowest ground under it, what is already rock
is left as rock, and the course drawn for the water line is laid at the ground
where the landing stone lies.

Pictures are not feet. On that first visit the Crossing was walked for the
first time, and three things no picture had shown were found within the hour.
The quay in the harbour stood one block above the sea, and neither a swimmer
nor someone stepping out of a boat can climb that: a quay needs a stone whose
top is at the water line. The terrace the harbour stair comes up to had no
way off it, because one corner block of its parapet closed the gap to the
road. And the last steps of the upper stair were missing: the opening cut for
it in the watch room's floor had been written after the stair and had wiped
its top. All three were mended in the world by hand and in the design, and
the sea mark was drawn with them in mind: a landing stone, a ladder that ends
at a floor and not at a hatch.

`design` draws one as pictures: alone on flat ground from any side, or laid
into the world at a place, seen from where the body stands, so a tower can be
looked at in its landscape before a single block is placed. Nothing in the
world changes. The same from a shell, without the game:

```
node scripts/design.js lighthouse --png out --views SE,NW --options '{"height":19}'
node scripts/design.js crossing --png out --eye "62 5 -22" --look "43 16 12" --label boat
```

The second line puts the camera by hand, in the plan's own coordinates: what
someone in a boat under the bridge would see, or someone standing in the
keeper's hall looking up the well of the stair. A large design is judged from
where people will stand in it, not only from the air.

`build_design` builds one, every block with its orientation. In the game a
block's orientation comes from how it is placed, not from choosing a state,
so the hands do what a player's hands do: stairs face where the body looks and
stand on their heads when placed against a ceiling or the upper half of a side
face; a log takes the axis of the face it is placed against; a wall torch or a
ladder goes on the block behind it; a door's hinge follows the half of the
floor that was clicked, with a temporary block beside it when the neighbours
would hang it the other way; a shutter is placed and then clicked open. The
order sees to it that supports stand first, and doors go in last so the
doorway stays a way in and out. The rules are those of `build`: exact
materials or nothing is placed, nothing in the way is broken except natural
ground with `replace`, own scaffolding is taken down. At the end every cell is
read back and compared with the settled plan, and a mismatch is reported cell
by cell. A block that came out turned the wrong way is taken back and placed
again, if this build placed it. A second call after an interruption carries
on where the first stopped.

```json
{ "name": "cottage", "at": "110 64 261", "turn": 1, "replace": true, "dry_run": true }
```

Not placed by hand yet: water, lava, fire, farmland, paths, potted plants.
Signs get no writing. On foot, everything a design needs has to fit one
inventory.

The first pictures paid for themselves at once: a gap in the lighthouse's
shoulder, where the tower narrows, and a railing that did not join on the
diagonals were both seen in a picture and fixed in the design, with no block
laid.

A design can also be asked whether hands could lay it at all
(`node scripts/design.js crossing --standing`): `src/standing.js` grows the
plan from the ground by the hands' own rules for how each block is placed,
and reports every block that would never have a neighbour to be placed
against. And it can be looked at by night (`--time 18000`), with the light
worked out as the game spreads it, to see what the lanterns do.

## Wings

Hands and feet are for a house. A lighthouse eighty blocks high standing in
the sea is another matter, and for that there are wings (`src/wings.js`): in
creative mode `build_design` flies. In survival nothing changes. Wings were
written by a helper Claude and are used by the test player only.

- **Flight.** For the length of the job the body's own physics is off and the
  body says where it is, five blocks at a time. The server asks of a creative
  player only that each place it arrives at is free, not what lies between
  two places, so a room that the finished walls have closed can still be
  worked in: one step takes the body through the wall.
- **Reach, not sight.** The server lets a creative player click any block
  whose nearest point is within 6 of the eyes, seen or not. So the body
  hovers one block above the layer it is laying, over one 7x7 tile after
  another, and clicks every cell of the tile from there. Bottom layer first.
- **Every block as written.** Which neighbour is clicked, where on its face
  and where the head looks is the walking hands' knowledge, used unchanged.
  Where the look decides the block, the look is sent in the same breath as
  the click; plain blocks need none.
- **Items** come out of the creative inventory into the hotbar as they are
  needed (the hotbar is overwritten). Nothing is carried, and a plan may be
  any size.
- **Waiting.** A cell with no neighbour to click yet waits: a lantern for its
  ceiling, a chain for the link above it. What is still waiting when the top
  is laid is done then. When nothing else is left, a cell that may have one
  gets a temporary block, taken away again at once. Doors go in last;
  shutters, gates and doors written open are clicked open.
- **In the sea** a block takes the water's place; water is never dug. Kelp is
  broken first, since the game will not place into it. A cell that is buried
  (natural ground there, and natural ground over it) is left and counted as
  "in the ground": a pier can be drawn down to the deepest part of the sea
  bed and is not dug into the shore where the bed is higher. A cave under the
  ground is left in the same way, its air, its water and its floor: nobody
  sees into it and nobody gets to it without digging. The top block of
  natural ground is replaced only with `replace`. Cells the plan leaves out
  are never touched. A fish in a cell is waited for, a few seconds; a cell it
  will not leave is reported with its name.
- **What it breaks:** natural ground and wild plants with `replace`, kelp,
  its own temporary blocks, and blocks this same run placed that came out
  wrong. Nothing else.
- **The account** is the walking hands' account, with "in the ground" added,
  and at the end every cell is read back against the settled plan. A second
  call carries on where the first stopped. While it runs, `status` and `wait`
  say how far it is.

With the test player, from a shell:

    $env:MINECRAFT_MCPL_CONFIG = "local-server\testbot.config.json"
    node scripts/fly-build.js crossing --at "x y z" --options '{"foot":10}' --turn 1 --replace

It joins, puts the test player into creative mode by the console, flies the
design, prints the account, puts the player back into the mode it found, and
leaves. It runs with the test player's config and no other: a body that lives
in the world with other people builds with its hands.

Measured on Paper 1.21.11 on a laptop: a box of plain blocks at 26 blocks a
second; the Crossing, 12,307 blocks in a lake, in 9 minutes 21 seconds with
no cell failed and every cell read back as planned.

Then the real one, in a strait seventy blocks across and twenty-one deep:
13,280 blocks placed, 3,503 cells left in the ground, 13,649 of 13,649 read
back as planned, and the beacon lit. It took four flights instead of one,
and each stop taught something the lake had not. The body's reflex to swim up
when its air runs low has to stand down in creative mode, where nobody
drowns. Under the island there was a cave, a hundred cells of the pier's foot
hanging in its hollow where no flight can reach: the search for a way in ran
without a pause until the server let go of a body that no longer answered, so
a cave is now left alone and a search that fails pauses. And the rule that
leaves a cave alone must not take the plan's own andesite wall over a doorway
for the ground, or the doors are never hung.

The four sea marks, about 1,100 to 1,400 blocks each in ten to sixteen blocks
of water, took under a minute apiece (24 blocks a second), none failed. One
more thing was learned mending the lighthouse afterwards: a small plan laid
inside a building of natural stone looks like a cave to that same rule, since
the stone overhead is not its own. Naming the stone overhead in the plan, as
it stands, is enough.

## The logbook

The mind hears events and tool results. Neither says where the feet were a
moment before a fall, which block the walk had just set down, or what the
planner had decided. One evening the body fell to its death in a cavern, a long
way under the place it had been sent to, and nothing it had written said how.
So it keeps a logbook now, like a ship's: a file a day for each player name
under `local/logbook/<name>/` (not in git), one JSON object a line.

What goes in:

- **Where it is**, sampled four times a second and written when something
  changed: a step taken, a rise or a drop, leaving or meeting the ground or
  the water, health, air, the job under way; and once in ten seconds
  regardless. A fall of thirty blocks leaves six lines, each with its
  vertical speed.
- **What the hands do**: every block dug or set down, with what and where, and
  every one that failed, with why. The walk digs and builds through the same
  calls, so its work is there too. A block is written as placed when the
  server has shown it; one the server refused is written as failed, with the
  server's reason. (The builder sends its requests a layer lower and checks
  the world itself afterwards; its lines say "set down".)
- **What the walk decides**: its goal, each plan in a line (how many steps, how
  many blocks to place and to dig, how many leaps, how low and how high it
  goes), and each time it throws a plan away, with the planner's reason.
- **What the mind asked and was told**: every tool call with its arguments and
  the start of its answer, and every event, at the moment it happened.
- **What the server says and does**: every chat and system line, and every
  time it puts the body somewhere.
- **At a death**: where, during what, and what the body carried a moment
  before. The server empties the pockets as the things drop, so the list is
  the one taken a few seconds earlier.

A password never goes in: an argument whose name says it is one is written as
`***`, and so is what follows a login command. The files hold what other
players said, with their names, which is why they stay under `local/`.

To read it:

```
node scripts/logbook.js                  the last two minutes that were written
node scripts/logbook.js --last 10m       the last ten minutes
node scripts/logbook.js --death          the two minutes before the latest death, and what I carried
node scripts/logbook.js --from 17:20 --to 17:22:30
node scripts/logbook.js --without at     everything but where I was
node scripts/logbook.js --only placed,dug,path
node scripts/logbook.js --name Alex      another player's logbook
```

A stretch of it, from a trial in which the test player was sent up a tower of
its own building and then walked off the top:

```
20:15:09.3  > go_to {"x":3004,"y":120,"z":3001,"build":true,"range":1}
20:15:09.3  job: go to 3004 120 3001 (may build)
20:15:09.5  goal: GoalNear 3004 120 3001
20:15:10.5  path success: 32 steps, 31 to place, 0 to dig, 0 leaps, y 90..120 (thought 1020 ms)
...
20:16:57.3  at 3007.7 116.3 3001.5  air  vy -0.65
20:16:57.8  at 3009.6 107 3001.5  air  vy -1.25
20:16:58.3  at 3011.2 92.2 3001.5  air  vy -1.74
20:16:58.6  at 3011.6 84 3001.5  ground  vy -0.08
20:16:58.6  DEATH at 3011.6 84 3001.5. Carried: coal x6, oak_boat, cobblestone x33, ...
```

The message that tells the mind of a death says where to look. Fourteen days
are kept (`logbookDays` in the config); `"logbook": false` keeps none, and
`MINECRAFT_MCPL_LOGBOOK` names another folder. An hour of play is a few
hundred kilobytes. If the logbook cannot be written, the body plays on without
it and says so once on stderr.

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
  "leaveWhenAloneMinutes": 5,
  "home": { "bed": [10, 64, 20], "shelter": [12, 64, 20], "radius": 64 }
}
```

`home` switches the habits on: `bed` is the body's own bed, `shelter` a spot
under a roof, and beyond `radius` blocks from the bed the body counts as away
and keeps no habits. `"habits": false` switches them off.

`aliases` are extra names that count as being spoken to. The body joins in
offline mode. If the server runs a login plugin (AuthMe and its relatives), the
body registers on first join with a password it generates and saves in the
same file as `loginPassword`, and logs in with it afterwards.

## A server to play on

It was built and tested against Paper 1.21.11 in offline mode, with a
whitelist, AuthMe Reloaded 6.0.1 and ViaVersion, on a laptop. An offline-mode
server shows everyone in a default skin; SkinsRestorer (15.12.6 here) gives
the people who play from real accounts their own skins back, by name, while
the body goes on joining with its password. The body has a face of its own
too: `scripts/skin.js` paints `skins/Anthropologos.png`, a lighthouse keeper
whose head is a lantern, and `/skin url` with that file's address puts it on
once. The eyes draw a player in their own skin when a file with their name
lies in `skins/` or in `local/skins/`, and the body puts other players' skins
there itself when it first sees them, from the game's texture store and from
no other address. Such a server
goes in `local-server/` (not in git). `scripts/rcon.js` sends console commands
to it over RCON, reading the password from `local-server/rcon-password.txt`:

```
node scripts/rcon.js "time set day" "whitelist add Anthropologos"
```

Use it only on a server that is yours.

A play session begins and ends the same way every time, so that is one line
each (Windows, PowerShell):

```
scripts\play.ps1 start     # start it if it is not up, wait until it listens, print the addresses
scripts\play.ps1 status    # is it up, who is in, the addresses
scripts\play.ps1 stop      # save the world and stop; refuses while someone is in, unless -Force
```

`start` prints the address for the computer itself and the one to give the
others on the same network. That one is read fresh each time: it changes
whenever the computer changes network, and it did three times in two days.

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
6. **Light.** prismarine-chunk reads each light array in groups of eight
   bytes back to front, so inside every row of sixteen cells the pairs come
   out mirrored: open sky reads dark in stripes and solid blocks read lit.
   `src/scene.js` reads the arrays through the same mirror, which puts them
   right (checked in the world: only that way is open sky 15 and stone 0).
7. **Biome names.** A block's `biome.name` is empty on this version. The
   registry knows the names by id, and the scene asks it.
8. **Riding.** mineflayer does not clear an entity's `vehicle` when it steps
   out, so everybody who ever sat in a boat still "rides" it. The scene
   believes it only when the two are in the same place.
9. **Creative inventory.** `bot.creative.setInventorySlot` waits 400 ms for a
   refusal that never comes, and called without the wait it never frees the
   slot again. Wings writes `set_creative_slot` itself.
10. **Creative flight.** `bot.creative.flyTo` leaves the physics on. Against a
    block it pushes for ever while the server sets it back; under water the
    body floats up and away. Wings switches the physics off and moves the
    body itself.
11. **Clicks.** Paper takes nine use-item clicks in 300 ms and drops the rest
    without a word (`spam-limiter.incoming-packet-threshold`). Wings sends
    nine and waits out the window.
12. **A swallowed move.** After the server has put a player somewhere (on
    joining, by a command, or back where it was), CraftBukkit drops one of
    the next moves or turns whole. Wings offers it a turn to swallow.
13. **Riders.** When someone gets out of a boat the server sends the boat's
    new, shorter list of passengers. The library adds whoever is on the list
    and never lets go of whoever is no longer on it, so that player stays
    "in" the boat for ever; and it never moves a rider with the vehicle. Ask
    where they are and you are told where they got in, or where the boat was
    left. The body listens to the same packet and lets them go, and carries
    riders along when their vehicle moves.
14. **A boat is solid.** To the game a boat holds whoever stands on it, like
    a block. The library's physics knows only blocks, so a body standing on a
    boat sinks into it, the server refuses the step and puts it back, ten
    times a second, and it can neither walk off nor fall off. After each tick
    of the library's physics the body looks for a hull under its feet and
    stands on it.
15. **Getting out of bed.** Since 1.21.6 the game numbers a player's
    commands differently, and the library's `wake()` still sends the old
    number for "leave bed", which now means "stop sprinting". The server
    went on holding the body asleep in its bed while the body's own picture
    of itself walked off and built: it surveyed a field, set four corner
    posts and said so in chat, and none of it had happened. A friend said
    "but you are still in bed, that is how I see you". The body sends the
    right number itself and does not start anything until the server has
    let it up.
16. **Two maps are one item.** When a window closes, the library copies the
    pockets back only where an item differs, and it compares kind, count
    and the old-style tag: what an item has carried since 1.20.5 (its
    components) is not looked at. A map taken out of a cartography table
    has a new number and is otherwise the same, so the pockets went on
    holding the old map, and the body read the wrong sheet. The body sets
    such slots right itself when a window closes.
17. **Setting a boat down breaks the connection, quietly.** `bot.placeEntity`
    with a boat in hand writes a packet this version cannot encode. The
    error is raised inside the library's writer, which is then destroyed:
    the body goes on hearing the server, the server hears nothing more from
    the body, and thirty seconds later it drops it ("Timed out"). In
    between the body believed it spoke and acted. A boat is set down by
    looking at the place and using the item (`launch`). And the body now
    watches its own writer: when it breaks, it closes the connection at once
    and says why, instead of going on as a ghost.
18. **Someone else's air.** The library reads the air of whichever entity
    the server last sent word about as the body's own: a friend diving
    thirty blocks off, a squid. The reading ran down on dry planks, and at
    the next water the body swam up for air it had. The body reads its own
    air from its own entity alone (`keepOwnAir`).
19. **Ghost air.** When the library's dig timer ends, it puts air into its
    world whether the server broke the block or not. Where the server did
    not, the pathfinder plans through the block, the legs jump into it and
    the server puts the body back, a few times a second; once for forty
    seconds.
    Put back three times in one place during a walk, the body use-clicks the
    free cells around it with a hand that does nothing, the server answers
    each click with the cell's true state, and the walk goes on.
20. **The edge of lava.** The planner will not stand in lava, but it walks
    along its very edge, and a diagonal step needs only one of its two
    corners free: the other may be lava. A body 0.6 wide that is seldom in
    the middle of its cell has its edge in the lava on such a step. In the
    Nether that cost seven health the first time and a life the second, at
    the same pool. A cell with lava in any of the eight cells around it, at
    its level or one above, is now no step at all, and a shore with lava one
    block down is a dear one (`lavaCost`).
21. **A running jump over an abyss.** The planner counts a jump across a
    ditch and a jump across a chasm as the same step, and a jump that fails
    (a hand busy with food, a server that puts the body back) ends wherever
    the gap ends: seventeen blocks down the well of a stair the walk had
    just dug, to 3 health. The path that led into the lava had five such
    jumps. Running jumps are off until the body can tell a shallow gap from
    a deep one.

## Limits

What a user of this body will meet, as it stands. Not a list of plans.

- The legs do not know that an open hatch over a ladder is a rung.
- `build` scaffolds with dirt and nothing else, and from behind a closed door
  it calls every cell out of reach: go through the door first.
- `craft` makes what is missing one step back (planks from the logs it
  carries, sticks from planks) and no further, and it does not put charcoal
  where a recipe names coal. It says what it lacks.
- `build_design` wants every item in the inventory first. There is no
  smelting tool.
- `sail` steers on open water only. Twice, on open water, the server
  refused every move of the boat toward one side and I did not find what
  stood there; from two blocks away the same water was free. The helm now
  says so when it happens, and that is all it knows.
- On a ladder set one block up a wall, from the bottom of a pit, the legs
  stood still: the first rung wants a jump they do not make.
- The body finds blocks through stone (`collect`, `look`, the ores it
  lists). In a survival world that is x-ray; say so to those you play with.
- A long way on foot follows the ground wherever it leads. It walked down
  into a ravine forty blocks deep and found no way out without digging; and
  with digging allowed and no height in the target it went on down through
  the caves to the bottom of the world. For a far place: no `dig` without a
  `y`, and a point to pass through where a ravine is known.
- In `run_js` a loop that never waits starves the connection: the body
  cannot answer the server while my own code holds it, and thirty seconds
  of that is a drop ("Timed out").
- `follow` goes where the one it follows goes, under water too; the breath
  reflex then takes it up for air.
- The locator bar does not see into another world (the Nether from the
  overworld).
- `eat` and `attack` are written and have hardly been played with: the
  world they grew up in is on peaceful.
- `place` found no way to a gap in a tree trunk two blocks up, right beside
  the body; by hand the block went in. And a block broken from farther off
  than the arm reaches (in `run_js`) is gone for the body and still there for
  the server, until the body joins again.
- In pictures: no armour on players, no particles, no writing on signs, no
  banners or heads; an item frame and the rarer creatures are plain boxes;
  clouds are drawn but never where the game has them.

## Tests

`npm test` runs the unit tests: the senses and the event log, the logbook, the plan side of
the builder, scenes, blueprints, shapes, roofs, the sketchbook, paper maps,
and the renderer (on small scenes made by hand, in flat colours, so they need no game
files). Everything that touches a world was tested by playing, alone, with a
second scripted body, and with two people.
