// What scripts/blueprint-try.js runs inside the server process (through
// run_js): test blueprints for the builder, built by the test player at the
// test site and nowhere else. Console commands go through scripts/rcon.js,
// which reads its password itself.

import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Blueprint, AIR } from '../src/blueprint.js';
import { walls, floor, box, stairs, slab } from '../src/shapes.js';
import { gableRoof, hipRoof } from '../src/architecture.js';
import { buildBlueprint, checkBlueprint } from '../src/build.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Nothing here may build outside this box.
const SITE = { x0: 40, x1: 160, z0: 230, z1: 340 };
const LAB_Y = 150; // the floor of the lab in the sky: flat, lit, and gone without a trace afterwards

const rcon = (...cmds) => new Promise((resolve) => {
  execFile(process.execPath, [join(ROOT, 'scripts', 'rcon.js'), ...cmds], (err, stdout, stderr) => resolve(`${stdout}${stderr}`.trim()));
});

function inSite(plan, at) {
  const b = plan.bounds();
  const lo = [b.min[0] + at[0], b.min[2] + at[2]];
  const hi = [b.max[0] + at[0], b.max[2] + at[2]];
  if (lo[0] < SITE.x0 || hi[0] > SITE.x1 || lo[1] < SITE.z0 || hi[1] > SITE.z1) throw new Error(`That would build outside the test site (x ${lo[0]}..${hi[0]}, z ${lo[1]}..${hi[1]}).`);
}

async function until(condition, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (condition()) return true; await new Promise((r) => setTimeout(r, 100)); }
  return false;
}

/** Put the test player at a place, with exactly what the plan needs plus scaffolding and tools. */
async function equip({ bot, body, Vec3, log }, plan, at, stand, extra = {}) {
  inSite(plan, at);
  const me = bot.username;
  if (me === 'Anthropologos') throw new Error('This is for the test player only.');
  await rcon(`tp ${me} ${stand.join(' ')}`);
  const b = plan.bounds();
  // (the chunk under the feet too: it can arrive after the ones the plan lies in)
  await until(() => bot.entity.position.distanceTo(new Vec3(...stand)) < 3 && bot.blockAt(bot.entity.position.offset(0, -1, 0)) && bot.blockAt(new Vec3(b.max[0] + at[0], at[1], b.max[2] + at[2])) && bot.blockAt(new Vec3(b.min[0] + at[0], at[1], b.min[2] + at[2])), 15_000);
  const gifts = { ...plan.materials(), dirt: 64, iron_pickaxe: 1, iron_shovel: 1, iron_axe: 1, ...extra };
  await rcon(`clear ${me}`, ...Object.entries(gifts).filter(([, n]) => n > 0).map(([item, n]) => `give ${me} ${item} ${n}`));
  const count = (name) => body.carried(name).reduce((n, it) => n + it.count, 0);
  const got = await until(() => Object.entries(gifts).every(([item, n]) => n <= 0 || count(item) >= n), 8000);
  if (!got) log(`not everything arrived: ${Object.entries(gifts).filter(([item, n]) => count(item) < n).map(([item, n]) => `${item} ${count(item)}/${n}`).join(', ')}`);
}

/** Start the build as a job; the driver waits for its end. */
async function run(ctx, name, plan, at, { replace = false, stand, extra, dry = false, give = true } = {}) {
  const { body, log } = ctx;
  if (give) await equip(ctx, plan, at, stand, extra);
  const dryRun = await buildBlueprint(body, null, plan, at, { replace, dry_run: true });
  log(dryRun.text);
  if (dry) return 'dry run only';
  globalThis.blueprintTry = { name, plan, at, result: null };
  const job = body.startJob(`blueprint ${name}`, async (j) => {
    const r = await buildBlueprint(body, j, plan, at, { replace });
    globalThis.blueprintTry.result = r;
    const line = `${r.text} [ok ${r.ok}, ${r.seconds} s]`;
    if (!r.ok) throw new Error(line);
    return line;
  }, { kind: 'hands' });
  return `started job: ${job.label}, ${plan.size} cells at ${at.join(' ')}`;
}

/**
 * A second opinion that does not pass through the body's own picture of the
 * world: the server itself is asked, cell by cell, whether the block there
 * is the block as the plan writes it (`execute if block`).
 */
async function askServer(plan, at) {
  const cells = [...plan].filter(([, , , spec]) => spec !== AIR);
  const out = await rcon(...cells.map(([x, y, z, spec]) => `execute if block ${x + at[0]} ${y + at[1]} ${z + at[2]} ${spec}`));
  const answers = out.split(/\n(?=> )/);
  const no = answers.filter((a) => !/Test passed/.test(a));
  return `the server agrees on ${answers.length - no.length} of ${cells.length} written blocks${no.length ? `; not on:\n${no.slice(0, 40).join('\n')}` : ''}`;
}

/** After the job: everything the result holds, in full. */
export async function after({ body, log }, name) {
  globalThis.blueprintUnfumble?.();
  const t = globalThis.blueprintTry;
  if (!t) return 'nothing was run';
  const r = t.result;
  if (!r) {
    const check = checkBlueprint(body, t.plan, t.at);
    return `no result (stopped?). Read back now: ${check.right} of ${check.cells} right, ${check.mismatches.length} differ.`;
  }
  for (const f of r.failed) log(`failed ${f.x - t.at[0]} ${f.y - t.at[1]} ${f.z - t.at[2]} (${f.x} ${f.y} ${f.z}): ${t.plan.get(f.x - t.at[0], f.y - t.at[1], f.z - t.at[2])}: ${f.reason}`);
  for (const m of r.mismatches) log(`${m.kind} ${m.x - t.at[0]} ${m.y - t.at[1]} ${m.z - t.at[2]} (${m.x} ${m.y} ${m.z}): want ${m.want} | got ${m.got}`);
  log(await askServer(t.plan, t.at));
  return { ok: r.ok, cells: r.cells, placed: r.placed, already: r.already, dug: r.dug, cleared: r.cleared, redone: r.redone, failed: r.failed.length, mismatches: r.mismatches.length, scaffold: r.scaffold, seconds: r.seconds, stand: r.stand, inside: r.inside, note: r.note };
}

// ------------------------------------------------------------------ the lab

const LAB = { x0: 44, x1: 92, z0: 236, z1: 284 };

/** One written block in a booth of its own on the lab floor (y 0 of the plan is that floor), with the neighbours it needs. */
function booth(plan, i, j, spec, { back = null, raised = false, ceiling = false, on = null } = {}) {
  const x = 2 + i * 4;
  const z = 2 + j * 4;
  const y = raised || on ? 2 : 1;
  const off = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
  if (back) {
    const [dx, dz] = off[back];
    for (let h = 1; h <= (ceiling ? 3 : y); h++) plan.set(x + dx, h, z + dz, 'stone_bricks');
    if (ceiling) plan.set(x, 3, z, 'stone_bricks');
  }
  if (on) plan.set(x, 1, z, on);
  plan.set(x, y, z, spec);
}

const FOUR = ['north', 'east', 'south', 'west'];
const OPP = { north: 'south', south: 'north', east: 'west', west: 'east' };

/** Every kind of oriented block, each in every direction, each with exactly the neighbours a player would use. */
function kindsPlan(part) {
  const plan = new Blueprint('kinds');
  const rows = [];
  const row = (...cells) => rows.push(cells);
  if (part === 1) {
    row(...FOUR.map((f) => [`oak_stairs[facing=${f},half=bottom]`]));
    row(...FOUR.map((f) => [`oak_stairs[facing=${f},half=top]`, { back: 'north', raised: true }]));
    row(['oak_stairs[facing=east,half=top]', { back: 'north', ceiling: true, raised: true }], ['oak_slab[type=bottom]'], ['oak_slab[type=top]', { back: 'west', raised: true }], ['oak_slab[type=double]'],
      ['oak_slab[type=top]', { back: 'south', ceiling: true, raised: true }], ['oak_slab[type=bottom]', { back: 'east', raised: true }]);
    row(['oak_log[axis=y]'], ['oak_log[axis=x]', { back: 'west' }], ['oak_log[axis=z]', { back: 'south' }], ['oak_log[axis=x]', { back: 'north' }], ['oak_log[axis=z]'], ['iron_chain[axis=x]', { back: 'east' }]);
    row(...FOUR.map((f) => [`wall_torch[facing=${f}]`, { back: OPP[f] }]), ['torch', { back: 'north' }], ['torch']);
    row(...FOUR.map((f) => [`ladder[facing=${f}]`, { back: OPP[f] }]), ['lantern[hanging=false]', { back: 'north' }], ['lantern[hanging=true]', { back: 'north', ceiling: true, raised: true }]);
    row(...FOUR.flatMap((f) => [[`oak_door[facing=${f},hinge=left]`], [`oak_door[facing=${f},hinge=right]`]]));
    row(...FOUR.map((f) => [`red_bed[facing=${f}]`]), ...FOUR.map((f) => [`oak_fence_gate[facing=${f}]`]));
  } else if (part === 2) {
    row(...FOUR.map((f) => [`chest[facing=${f}]`]), ...FOUR.map((f) => [`furnace[facing=${f}]`]));
    row(...FOUR.map((f) => [`oak_trapdoor[facing=${f},half=bottom]`, { back: OPP[f] }]), ...FOUR.map((f) => [`oak_trapdoor[facing=${f},half=top]`, { back: OPP[f] }]));
    row(...FOUR.map((f) => [`oak_trapdoor[facing=${f},half=bottom]`]), ['oak_trapdoor[facing=north,half=top]', { back: 'east', ceiling: true, raised: true }], ['oak_trapdoor[facing=east,half=top]'],
      ['barrel[facing=up]'], ['barrel[facing=north]']);
    row(['barrel[facing=down]'], ['hopper[facing=down]'], ['hopper[facing=east]', { back: 'east' }], ['lever[face=wall,facing=south]', { back: 'north' }], ['lever[face=floor,facing=east]'],
      ['stone_button[face=wall,facing=west]', { back: 'east' }], ['stone_button[face=floor,facing=north]'], ['stone_button[face=ceiling,facing=south]', { back: 'north', ceiling: true, raised: true }]);
    row(['oak_sign[rotation=4]'], ['oak_sign[rotation=13]'], ['oak_wall_sign[facing=east]', { back: 'west' }], ['end_rod[facing=up]'], ['end_rod[facing=west]', { back: 'east' }], ['anvil[facing=east]'], ['anvil[facing=north]'], ['campfire[facing=west]']);
    row(['observer[facing=north]'], ['observer[facing=up]'], ['piston[facing=up]'], ['piston[facing=south]'], ['dispenser[facing=down]'], ['lectern[facing=west]'], ['carved_pumpkin[facing=east]'], ['white_glazed_terracotta[facing=south]']);
    row(['soul_lantern[hanging=true]', { back: 'west', ceiling: true, raised: true }], ['redstone_wall_torch[facing=north]', { back: 'south' }], ['white_carpet'], ['dandelion', { on: 'grass_block' }], ['skeleton_skull[rotation=2]'],
      ['white_banner[rotation=6]'], ['bookshelf'], ['glass']);
    row(['chest[facing=north,type=single]'], ['oak_slab[type=top]'], ['stone_stairs[facing=south,half=top]'], ['smooth_stone_slab[type=double]']);
  }
  rows.forEach((cells, j) => cells.forEach(([spec, opts], i) => booth(plan, i, j, spec, opts)));
  return plan;
}

/** Arrangements whose corners and arms the server works out: what settle says against what the game does. */
function settlePlanOf() {
  const plan = new Blueprint('settle');
  // a hip roof ring and a second one in it, on the floor: outer corners
  plan.add(hipRoof({ width: 5, depth: 4, stairsBlock: 'oak_stairs', slabBlock: 'oak_slab', overhang: 0 }), [1, 1, 1]);
  // an L of stairs: an inner corner (a roof valley)
  for (let x = 8; x <= 11; x++) plan.set(x, 1, 1, stairs('oak_stairs', 'south'));
  for (let z = 2; z <= 4; z++) plan.set(8, 1, z, stairs('oak_stairs', 'east'));
  // upside-down stairs under a ledge, with a corner, and a lower stair beside an upper one
  plan.fill([13, 3, 1], [16, 3, 4], 'stone_bricks');
  plan.fill([13, 1, 1], [13, 2, 1], 'stone_bricks');
  for (let x = 14; x <= 16; x++) plan.set(x, 2, 1, stairs('oak_stairs', 'south', { top: true }));
  for (let z = 2; z <= 4; z++) plan.set(13, 2, z, stairs('oak_stairs', 'east', { top: true }));
  plan.set(16, 1, 1, stairs('oak_stairs', 'south'));
  // stairs side by side facing the same way, one turned across, one facing the other way
  plan.set(18, 1, 1, stairs('oak_stairs', 'north')); plan.set(19, 1, 1, stairs('oak_stairs', 'north')); plan.set(20, 1, 1, stairs('oak_stairs', 'east'));
  plan.set(18, 1, 3, stairs('oak_stairs', 'north')); plan.set(18, 1, 4, stairs('oak_stairs', 'south'));
  plan.set(20, 1, 3, stairs('oak_stairs', 'north')); plan.set(20, 1, 4, stairs('oak_stairs', 'west')); plan.set(21, 1, 3, stairs('oak_stairs', 'west'));
  // fences: a run, a corner, against a block, glass, a stair's back and side, a gate both ways, a wall, a pane, a pumpkin, ice, leaves, another kind of fence
  for (let x = 1; x <= 5; x++) plan.set(x, 1, 8, 'oak_fence');
  for (let z = 9; z <= 11; z++) plan.set(5, 1, z, 'oak_fence');
  plan.set(0, 1, 8, 'stone_bricks'); plan.set(5, 1, 12, 'glass');
  plan.set(7, 1, 8, 'oak_fence'); plan.set(8, 1, 8, stairs('oak_stairs', 'west')); plan.set(7, 1, 9, stairs('oak_stairs', 'west')); plan.set(7, 1, 7, stairs('oak_stairs', 'south'));
  plan.set(10, 1, 8, 'oak_fence'); plan.set(11, 1, 8, 'oak_fence_gate[facing=north]'); plan.set(12, 1, 8, 'oak_fence'); plan.set(12, 1, 9, 'oak_fence_gate[facing=north]'); plan.set(12, 1, 10, 'oak_fence');
  plan.set(14, 1, 8, 'oak_fence'); plan.set(15, 1, 8, 'cobblestone_wall'); plan.set(14, 1, 9, 'glass_pane'); plan.set(14, 1, 7, 'pumpkin'); plan.set(13, 1, 8, 'ice');
  plan.set(17, 1, 8, 'oak_fence'); plan.set(18, 1, 8, 'oak_leaves'); plan.set(17, 1, 9, 'nether_brick_fence'); plan.set(17, 1, 7, 'spruce_fence'); plan.set(16, 1, 8, 'melon');
  plan.set(20, 1, 8, 'oak_fence'); plan.set(21, 1, 8, slab('oak_slab', { double: true })); plan.set(20, 1, 9, slab('oak_slab', { top: true })); plan.set(20, 1, 7, 'chest[facing=north]'); plan.set(19, 1, 8, 'oak_log[axis=x]');
  plan.set(23, 1, 8, 'nether_brick_fence'); plan.set(24, 1, 8, 'nether_brick_fence'); plan.set(23, 1, 9, 'nether_bricks'); plan.set(23, 1, 7, 'oak_fence_gate[facing=east]');
  // panes: a window in a wall, a corner, against a wall block, iron bars, a stair
  plan.fill([1, 1, 15], [5, 3, 15], 'stone_bricks'); plan.fill([2, 2, 15], [4, 2, 15], 'glass_pane');
  plan.set(7, 1, 15, 'glass_pane'); plan.set(8, 1, 15, 'glass_pane'); plan.set(8, 1, 16, 'glass_pane'); plan.set(9, 1, 15, 'iron_bars'); plan.set(7, 1, 14, 'cobblestone_wall'); plan.set(6, 1, 15, stairs('oak_stairs', 'east'));
  plan.set(11, 1, 15, 'glass_pane'); plan.set(13, 1, 15, 'white_stained_glass_pane'); plan.set(14, 1, 15, 'glass_pane'); plan.set(13, 1, 16, 'glass'); plan.set(13, 1, 14, 'oak_fence');
  // walls: a run, a corner, a crossing, a T, an end against a block, under blocks, under a slab, with a post on top, with a torch on top, two high
  for (let x = 1; x <= 5; x++) plan.set(x, 1, 20, 'cobblestone_wall');
  for (let z = 21; z <= 23; z++) plan.set(5, 1, z, 'cobblestone_wall');
  plan.set(0, 1, 20, 'stone_bricks');
  for (let x = 7; x <= 11; x++) plan.set(x, 1, 22, 'cobblestone_wall');
  for (let z = 20; z <= 24; z++) plan.set(9, 1, z, 'cobblestone_wall');
  for (let x = 13; x <= 17; x++) plan.set(x, 1, 20, 'cobblestone_wall');
  for (let z = 21; z <= 22; z++) plan.set(15, 1, z, 'cobblestone_wall');
  for (let x = 19; x <= 23; x++) plan.set(x, 1, 20, 'cobblestone_wall');
  for (let x = 19; x <= 23; x++) plan.set(x, 2, 20, 'stone_bricks');
  for (let x = 19; x <= 23; x++) plan.set(x, 1, 23, 'cobblestone_wall');
  for (let x = 19; x <= 23; x++) plan.set(x, 2, 23, slab('stone_slab'));
  for (let x = 25; x <= 29; x++) plan.set(x, 1, 20, 'cobblestone_wall');
  plan.set(27, 2, 20, 'cobblestone_wall');
  for (let x = 25; x <= 29; x++) plan.set(x, 1, 23, 'cobblestone_wall');
  plan.set(27, 2, 23, 'torch'); plan.set(26, 2, 23, 'oak_fence'); plan.set(28, 2, 23, 'lantern[hanging=false]');
  for (let x = 31; x <= 35; x++) { plan.set(x, 1, 20, 'cobblestone_wall'); plan.set(x, 2, 20, 'cobblestone_wall'); }
  for (let x = 31; x <= 35; x++) plan.set(x, 1, 23, 'cobblestone_wall');
  plan.set(33, 1, 24, 'glass_pane'); plan.set(33, 1, 22, 'oak_fence_gate[facing=east]'); plan.set(32, 2, 23, 'white_carpet'); plan.set(34, 2, 23, slab('stone_slab', { top: true }));
  // doors: a pair, one in a wall, one beside a single wall, and a bed
  plan.fill([1, 1, 27], [6, 3, 27], 'stone_bricks'); plan.fill([3, 1, 27], [4, 2, 27], AIR);
  plan.set(3, 1, 27, 'oak_door[facing=south,hinge=right]'); plan.set(4, 1, 27, 'oak_door[facing=south,hinge=left]');
  plan.fill([9, 1, 27], [11, 3, 27], 'stone_bricks'); plan.set(10, 1, 27, 'oak_door[facing=north,hinge=right]'); plan.set(10, 2, 27, AIR);
  plan.fill([14, 1, 27], [14, 2, 27], 'stone_bricks'); plan.set(15, 1, 27, 'oak_door[facing=north,hinge=left]');
  plan.fill([19, 1, 27], [19, 2, 27], 'stone_bricks'); plan.set(18, 1, 27, 'oak_door[facing=north,hinge=left]');
  plan.set(22, 1, 27, 'red_bed[facing=east]'); plan.set(26, 1, 27, 'chest[facing=north,type=right]'); plan.set(27, 1, 27, 'chest[facing=north,type=left]');
  return plan;
}

// --------------------------------------------------------------- the cottage

/** A 7x7 cottage: stone foundation, log posts, plank walls, a stair roof with gables, a door, windows, light and a bed. */
export function cottage() {
  const plan = new Blueprint('cottage');
  // the foundation, set into the ground, and the floor inside it
  plan.add(floor(7, 7, 'cobblestone'));
  plan.fill([1, 0, 1], [5, 0, 5], 'spruce_planks');
  // walls of planks between corner posts of logs, on a course of stone bricks
  plan.add(walls(7, 1, 7, 'stone_bricks'), [0, 1, 0]);
  plan.add(walls(7, 3, 7, 'oak_planks'), [0, 2, 0]);
  for (const [x, z] of [[0, 0], [6, 0], [0, 6], [6, 6]]) plan.fill([x, 1, z], [x, 4, z], 'oak_log[axis=y]');
  // the inside is air: whatever stands there is taken out
  plan.fill([1, 1, 1], [5, 4, 5], AIR);
  // beams along the tops of the long walls, and one across the room
  for (let z = 1; z <= 5; z++) { plan.set(0, 4, z, 'oak_log[axis=z]'); plan.set(6, 4, z, 'oak_log[axis=z]'); }
  for (let x = 1; x <= 5; x++) plan.set(x, 4, 3, 'oak_log[axis=x]');
  // the door in the south wall, two stones of path before it, windows in the other three
  plan.set(3, 1, 6, 'oak_door[facing=north,hinge=left]');
  plan.set(3, 2, 6, AIR);
  plan.set(3, 0, 7, 'cobblestone'); plan.set(3, 0, 8, 'cobblestone');
  for (const [x, z] of [[0, 2], [0, 4], [6, 2], [6, 4], [2, 0], [4, 0]]) plan.set(x, 2, z, 'glass_pane');
  for (const [x, z] of [[0, 2], [0, 4], [6, 2], [6, 4], [2, 0], [4, 0]]) plan.set(x, 3, z, 'glass_pane');
  // light: torches beside the door outside, a lantern under the beam, one on a fence post by the step
  plan.set(2, 3, 7, 'wall_torch[facing=south]');
  plan.set(4, 3, 7, 'wall_torch[facing=south]');
  plan.set(3, 3, 3, 'lantern[hanging=true]');
  plan.set(5, 1, 8, 'oak_fence'); plan.set(5, 2, 8, 'lantern[hanging=false]');
  // inside: a bed, a chest, a furnace, a ladder to the beam, and outside a little awning over each back window
  plan.set(1, 1, 1, 'red_bed[facing=north,part=head]'); plan.set(1, 1, 2, 'red_bed[facing=north,part=foot]');
  plan.set(5, 1, 1, 'chest[facing=south]');
  plan.set(5, 1, 5, 'furnace[facing=west]');
  plan.set(4, 1, 1, 'crafting_table');
  plan.set(1, 1, 5, 'ladder[facing=east]'); plan.set(1, 2, 5, 'ladder[facing=east]'); plan.set(1, 3, 5, 'ladder[facing=east]');
  plan.set(2, 4, -1, 'spruce_trapdoor[facing=north,half=top]'); plan.set(4, 4, -1, 'spruce_trapdoor[facing=north,half=top]');
  // the roof: spruce stairs over the walls, the ridge along z, gables closed with planks
  plan.add(gableRoof({ width: 7, depth: 7, stairsBlock: 'spruce_stairs', slabBlock: 'spruce_slab', gable: 'oak_planks', overhang: 1 }), [0, 5, 0]);
  // a round window in each gable
  plan.set(3, 6, 0, 'glass_pane'); plan.set(3, 6, 6, 'glass_pane');
  return plan;
}

// ----------------------------------------------------------------- scenarios

const scenarios = {
  /** The lie of the land in a square of the test site, to find a flat place. */
  async scan({ bot, Vec3, log }, { x = 100, z = 285, r = 24 } = {}) {
    await rcon(`spreadplayers ${x} ${z} 0 1 false ${bot.username}`);
    await until(() => Math.hypot(bot.entity.position.x - x, bot.entity.position.z - z) < 4, 8000);
    await until(() => bot.blockAt(new Vec3(x + r, 64, z + r)) && bot.blockAt(new Vec3(x - r, 64, z - r)), 15_000);
    const rows = [];
    let low = Infinity;
    const top = (cx, cz) => {
      for (let y = 140; y > 40; y--) {
        const b = bot.blockAt(new Vec3(cx, y, cz), false);
        if (b && !/^(air|cave_air|short_grass|tall_grass|fern|large_fern|dandelion|poppy)$/.test(b.name)) return { y, name: b.name };
      }
      return { y: 0, name: 'none' };
    };
    const grid = [];
    for (let cz = z - r; cz <= z + r; cz++) { const line = []; for (let cx = x - r; cx <= x + r; cx++) { const t = top(cx, cz); line.push(t); if (t.y && t.y < low) low = t.y; } grid.push(line); }
    for (const [i, line] of grid.entries()) {
      rows.push(`${String(z - r + i).padStart(4)} ${line.map((t) => (/water/.test(t.name) ? '~' : /leaves|log/.test(t.name) ? 'T' : /grass_block|dirt|sand|stone|gravel|podzol/.test(t.name) ? (t.y - low).toString(36) : '#')).join('')}`);
    }
    log(`x from ${x - r} to ${x + r}; heights above y ${low}; ~ water, T tree, # something built`);
    log(rows.join('\n'));
    return `at ${bot.entity.position}, time ${bot.time.timeOfDay}`;
  },

  /** The lab in the sky: a lit floor, flat, with nothing on it. `off` takes all of it away again. */
  async lab({ bot }, { off = false, wipe = false } = {}) {
    const { x0, x1, z0, z1 } = LAB;
    if (off || wipe) {
      const out = [];
      // `wipe` keeps the floor and takes away only what was built on it.
      for (let y = LAB_Y + 12; y >= LAB_Y - (wipe ? 0 : 1); y--) out.push(await rcon(`fill ${x0 - 2} ${y} ${z0 - 2} ${x1 + 2} ${y} ${z1 + 2} air`));
      await rcon(`kill @e[type=item,x=${x0 - 4},y=${LAB_Y - 6},z=${z0 - 4},dx=${x1 - x0 + 8},dy=24,dz=${z1 - z0 + 8}]`);
      return out.filter((l) => !/No blocks were filled/.test(l)).join('\n') || 'nothing was there';
    }
    const made = await rcon(`fill ${x0} ${LAB_Y - 1} ${z0} ${x1} ${LAB_Y - 1} ${z1} sea_lantern`);
    await rcon(`tp ${bot.username} ${x0 + 1.5} ${LAB_Y} ${z0 + 1.5}`);
    return made;
  },

  async kinds(ctx, { part = 1, dry = false } = {}) {
    const plan = kindsPlan(part);
    const at = [LAB.x0 + 2, LAB_Y - 1, LAB.z0 + 2];
    return run(ctx, `kinds ${part}`, plan, at, { stand: [LAB.x0 + 1.5, LAB_Y, LAB.z0 + 1.5], dry });
  },

  async settle(ctx, { dry = false } = {}) {
    const plan = settlePlanOf();
    const at = [LAB.x0 + 2, LAB_Y - 1, LAB.z0 + 2];
    return run(ctx, 'settle', plan, at, { stand: [LAB.x0 + 1.5, LAB_Y, LAB.z0 + 1.5], dry });
  },

  /** The rules about what is already there, and the honest failures: some cells are set by console first. */
  async rules(ctx, { dry = false } = {}) {
    const plan = new Blueprint('rules');
    const at = [LAB.x0 + 2, LAB_Y - 1, LAB.z0 + 2];
    const w = (x, y, z) => `${x + at[0]} ${y + at[1]} ${z + at[2]}`;
    plan.set(2, 1, 2, 'oak_stairs[facing=east]'); // a stair turned the other way stands there: occupied
    plan.set(6, 1, 2, 'oak_slab[type=double]'); // one slab is there: completed
    plan.set(10, 1, 2, 'oak_door[facing=north,hinge=left]'); plan.fill([11, 1, 2], [11, 2, 2], 'stone_bricks'); // the wall would hang it on the right
    plan.set(14, 1, 2, AIR); // dirt is there: dug out with replace
    plan.set(16, 1, 2, AIR); // planks are there: left alone and reported
    plan.set(18, 1, 2, 'stone_bricks'); // a grass block is there: dug out and replaced
    plan.set(22, 1, 2, 'oak_door[facing=east,hinge=right]'); plan.set(22, 1, 3, 'oak_door[facing=east,hinge=left]'); // a pair, the second made by the first
    plan.set(26, 1, 2, 'oak_door[facing=south,hinge=left]'); plan.set(27, 1, 2, 'glass_pane'); plan.fill([25, 1, 2], [25, 2, 2], 'stone_bricks'); // a pane where the counterweight would go
    plan.set(2, 1, 6, 'wall_torch[facing=east]'); // no wall behind it
    plan.set(6, 1, 6, 'water');
    plan.set(10, 2, 6, 'lantern[hanging=true]'); // nothing above
    plan.set(14, 3, 6, 'glass'); // too far from anything for one temporary block
    plan.set(18, 1, 6, 'oak_trapdoor[facing=north,half=top,open=true]'); // open is not the hands' business
    await rcon(`tp ${ctx.bot.username} ${LAB.x0 + 1.5} ${LAB_Y} ${LAB.z0 + 1.5}`);
    await until(() => ctx.bot.blockAt(new ctx.Vec3(at[0] + 20, at[1], at[2] + 4)), 10_000);
    ctx.log(await rcon(`setblock ${w(2, 1, 2)} oak_stairs[facing=west]`, `setblock ${w(6, 1, 2)} oak_slab[type=bottom]`, `setblock ${w(14, 1, 2)} dirt`, `setblock ${w(16, 1, 2)} oak_planks`, `setblock ${w(18, 1, 2)} grass_block`));
    return run(ctx, 'rules', plan, at, { replace: true, stand: [LAB.x0 + 1.5, LAB_Y, LAB.z0 + 1.5], dry });
  },

  /**
   * Clumsy hands: every other time the head is turned for a placement it
   * ends up looking the opposite way, so blocks come out turned wrong and the
   * builder has to notice, take them back and place them again. The plan gets
   * exactly its materials, so a block that is not fetched back is missed.
   */
  async fumble(ctx, { dry = false } = {}) {
    const plan = new Blueprint('fumble');
    const at = [LAB.x0 + 2, LAB_Y - 1, LAB.z0 + 20];
    for (let i = 0; i < 6; i++) plan.set(2 + i * 2, 1, 2, stairs('oak_stairs', ['east', 'south', 'west', 'north'][i % 4]));
    plan.set(2, 1, 5, 'chest[facing=west]'); plan.set(5, 1, 5, 'furnace[facing=north]'); plan.set(8, 1, 5, 'oak_fence_gate[facing=east]');
    plan.set(11, 1, 5, 'stone_bricks'); plan.set(11, 2, 5, 'stone_bricks'); plan.set(12, 2, 5, 'ladder[facing=east]');
    const { bot } = ctx;
    const look = bot.look;
    // Only the looks that orient a placement are level; per direction, every other one of those goes astray.
    const times = new Map();
    bot.look = (yaw, pitch, force) => {
      if (!force || pitch !== 0) return look(yaw, pitch, force);
      const n = times.get(yaw) ?? 0;
      times.set(yaw, n + 1);
      return look(n % 2 === 0 ? yaw + Math.PI : yaw, pitch, force);
    };
    globalThis.blueprintUnfumble = () => { bot.look = look; };
    return run(ctx, 'fumble', plan, at, { stand: [LAB.x0 + 1.5, LAB_Y, LAB.z0 + 19.5], dry });
  },

  /**
   * A small house on the lab floor, for stopping a build half way and picking it up again: a lid of
   * upper slabs on the walls (which cannot start from the top of a wall), things inside, a door.
   */
  async hut(ctx, { dry = false, give = true } = {}) {
    const plan = new Blueprint('hut');
    plan.add(walls(7, 3, 6, 'oak_planks'), [0, 1, 0]);
    plan.add(floor(7, 6, 'oak_slab[type=top]'), [0, 4, 0]);
    plan.fill([1, 1, 1], [5, 3, 4], AIR);
    plan.set(3, 1, 5, 'oak_door[facing=north]').set(3, 2, 5, AIR);
    plan.set(3, 4, 3, 'oak_planks').set(3, 3, 3, 'lantern[hanging=true]');
    plan.set(1, 2, 1, 'wall_torch[facing=east]');
    plan.set(5, 1, 1, 'red_bed[facing=south]');
    plan.set(0, 2, 3, 'glass_pane').set(6, 2, 3, 'glass_pane');
    plan.set(1, 1, 4, 'chest[facing=north]');
    const at = [LAB.x0 + 6, LAB_Y - 1, LAB.z0 + 6];
    return run(ctx, 'hut', plan, at, { stand: [LAB.x0 + 2.5, LAB_Y, LAB.z0 + 2.5], dry, give });
  },

  /** A hall of some five thousand cells, surveyed only: how long the look before building takes at that size. */
  async hall(ctx) {
    const plan = new Blueprint('hall');
    plan.add(floor(21, 31, 'stone_bricks'));
    plan.add(walls(21, 6, 31, 'oak_planks'), [0, 1, 0]);
    plan.fill([1, 1, 1], [19, 6, 29], AIR);
    plan.add(gableRoof({ width: 21, depth: 31, stairsBlock: 'spruce_stairs', slabBlock: 'spruce_slab', gable: 'oak_planks', overhang: 1 }), [0, 7, 0]);
    const at = [LAB.x0 + 12, LAB_Y, LAB.z0 + 8];
    inSite(plan, at);
    await rcon(`tp ${ctx.bot.username} ${LAB.x0 + 4.5} ${LAB_Y} ${LAB.z0 + 4.5}`);
    await until(() => ctx.bot.blockAt(ctx.bot.entity.position.offset(0, -1, 0)) && ctx.bot.blockAt(new ctx.Vec3(at[0] + 21, at[1], at[2] + 31)), 15_000);
    const t0 = Date.now();
    const r = await buildBlueprint(ctx.body, null, plan, at, { dry_run: true });
    return `${r.text}\n(${plan.size} cells surveyed in ${Date.now() - t0} ms)`;
  },

  /** The showcase: at x y z is the north-west corner of its foundation, y the level of the ground blocks it replaces. */
  async cottage(ctx, { x, y, z, dry = false, give = true, undoor = false } = {}) {
    if (![x, y, z].every(Number.isFinite)) throw new Error('cottage needs x, y, z');
    if (undoor) {
      // Take the door out and start from inside the room: the door must then be hung from outside all the same.
      await rcon(`tp ${ctx.bot.username} ${x + 3.5} ${y + 1} ${z + 3.5}`);
      await until(() => ctx.bot.blockAt(new ctx.Vec3(x + 3, y + 1, z + 6)), 10_000);
      ctx.log(await rcon(`fill ${x + 3} ${y + 1} ${z + 6} ${x + 3} ${y + 2} ${z + 6} air`, `kill @e[type=item,x=${x},y=${y},z=${z},dx=8,dy=4,dz=10]`));
      return run(ctx, 'cottage', cottage(), [x, y, z], { replace: true, stand: [x + 3.5, y + 1, z + 3.5], dry, give });
    }
    await rcon(`spreadplayers ${x - 3} ${z + 3} 0 1 false ${ctx.bot.username}`);
    await until(() => Math.hypot(ctx.bot.entity.position.x - (x - 3), ctx.bot.entity.position.z - (z + 3)) < 4, 8000);
    const p = ctx.bot.entity.position;
    return run(ctx, 'cottage', cottage(), [x, y, z], { replace: true, stand: [p.x, p.y, p.z], dry, give });
  },

  /** The build tool as it was, with a plan of shapes: it shares the hands, so it is tried again after every change to them. */
  async legacy(ctx, { x = 114, z = 274 } = {}) {
    const { makeBuildTool } = await import('../src/build.js');
    const { bot, body, log } = ctx;
    if (!(x >= SITE.x0 && x + 4 <= SITE.x1 && z >= SITE.z0 && z + 4 <= SITE.z1)) throw new Error('outside the test site');
    await rcon(`spreadplayers ${x - 2} ${z - 2} 0 1 false ${bot.username}`);
    await until(() => Math.hypot(bot.entity.position.x - (x - 2), bot.entity.position.z - (z - 2)) < 4 && bot.blockAt(bot.entity.position.offset(0, -1, 0)), 8000);
    const y = Math.floor(bot.entity.position.y);
    await rcon(`clear ${bot.username}`, `give ${bot.username} oak_planks 40`, `give ${bot.username} cobblestone 64`, `give ${bot.username} torch 2`, `give ${bot.username} dirt 32`);
    await until(() => body.carried('dirt').length > 0, 5000);
    const tool = makeBuildTool({ body, settle: async (job) => { await job.promise; return ''; } });
    const plan = [
      { shape: 'walls', from: [x, y, z], to: [x + 3, y + 5, z + 3], item: 'cobblestone' },
      { shape: 'clear', from: [x + 1, y, z], to: [x + 1, y + 1, z] },
      { shape: 'floor', from: [x, y + 6, z], to: [x + 3, y + 6, z + 3], item: 'oak_planks' },
      { shape: 'blocks', at: [[x + 1, y + 2, z - 1]], item: 'torch' },
    ];
    log(await tool.run({ plan, dry_run: true }));
    await tool.run({ plan });
    const left = await rcon(`fill ${x - 1} ${y} ${z - 1} ${x + 4} ${y + 8} ${z + 4} air replace cobblestone`, `fill ${x - 1} ${y} ${z - 1} ${x + 4} ${y + 8} ${z + 4} air replace oak_planks`,
      `fill ${x - 1} ${y} ${z - 1} ${x + 4} ${y + 8} ${z + 4} air replace wall_torch`, `fill ${x - 1} ${y} ${z - 1} ${x + 4} ${y + 8} ${z + 4} air replace dirt`);
    return `built at ${x} ${y} ${z} and taken away again:\n${left}`;
  },

  /** Stand somewhere at the test site (on the ground at x z) and do nothing, for a look around. */
  async stand(ctx, { x, z } = {}) {
    if (!(x >= SITE.x0 && x <= SITE.x1 && z >= SITE.z0 && z <= SITE.z1)) throw new Error('stand needs x and z at the test site');
    await rcon(`spreadplayers ${x} ${z} 0 1 false ${ctx.bot.username}`);
    await until(() => Math.hypot(ctx.bot.entity.position.x - x, ctx.bot.entity.position.z - z) < 4 && ctx.bot.blockAt(ctx.bot.entity.position.offset(0, -1, 0)), 8000);
    await new Promise((r) => setTimeout(r, 2500)); // the chunks around, for the picture
    return `at ${ctx.bot.entity.position}`;
  },

  /** Read a plan back without building: for looking at something built earlier. */
  async check({ body, log }, { what = 'cottage', x, y, z } = {}) {
    const plan = what === 'cottage' ? cottage() : what === 'settle' ? settlePlanOf() : kindsPlan(Number(what) || 1);
    const at = what === 'cottage' ? [x, y, z] : [LAB.x0 + 2, LAB_Y - 1, LAB.z0 + 2];
    const c = checkBlueprint(body, plan, at);
    for (const m of c.mismatches) log(`${m.kind} ${m.x - at[0]} ${m.y - at[1]} ${m.z - at[2]}: want ${m.want} | got ${m.got}`);
    return `${c.right} of ${c.cells} as planned, ${c.mismatches.length} differ, ${c.unseen} unseen`;
  },
};

export async function start(ctx, name, args) {
  const s = scenarios[name];
  if (!s) return `scenarios: ${Object.keys(scenarios).join(', ')}`;
  return s(ctx, args ?? {});
}
