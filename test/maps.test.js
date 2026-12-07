import test from 'node:test';
import assert from 'node:assert/strict';
import { SIDE, colorOf, MapSheet, Maps, boundsFrom, locate, drawSheet, describeSheet } from '../src/maps.js';
import { encodePng, decodePng } from '../src/see/png.js';

const WATER = 12 * 4 + 2; // base colour 12 at full brightness
const GRASS = 1 * 4 + 1;

test('a map byte is a base colour and a shade', () => {
  assert.deepEqual(colorOf(WATER), [64, 64, 255]);
  assert.deepEqual(colorOf(12 * 4 + 0), [45, 45, 180]);
  assert.deepEqual(colorOf(GRASS), [109, 153, 48]);
  assert.equal(colorOf(0), null, 'nothing drawn');
  assert.equal(colorOf(3), null, 'still nothing: base 0 in any shade');
});

test('a sheet arrives whole, then in rectangles', () => {
  const maps = new Maps();
  assert.equal(maps.get(7), null);
  maps.apply({ itemDamage: 7, scale: 2, locked: false, columns: SIDE, rows: SIDE, x: 0, y: 0, data: Buffer.alloc(SIDE * SIDE, WATER) });
  const sheet = maps.get(7);
  assert.equal(sheet.whole, true);
  assert.equal(sheet.scale, 2);
  assert.equal(sheet.blocksPerPixel, 4);
  assert.equal(sheet.across, 512);
  assert.equal(sheet.drawn, SIDE * SIDE);

  // A patch three wide and two high at column 10, row 20.
  maps.apply({ itemDamage: 7, scale: 2, locked: false, columns: 3, rows: 2, x: 10, y: 20, data: Buffer.from([GRASS, GRASS, GRASS, 0, 0, 0]) });
  assert.equal(sheet.colors[10 + 20 * SIDE], GRASS);
  assert.equal(sheet.colors[12 + 20 * SIDE], GRASS);
  assert.equal(sheet.colors[13 + 20 * SIDE], WATER, 'beside the patch nothing changed');
  assert.equal(sheet.colors[11 + 21 * SIDE], 0);
  assert.equal(sheet.drawn, SIDE * SIDE - 3);

  // Markers alone, with no pixels: the sheet stays.
  maps.apply({ itemDamage: 7, scale: 2, locked: false, icons: [{ type: 0, x: 4, z: -6, direction: 8 }], columns: 0 });
  assert.equal(sheet.markers.length, 1);
  assert.equal(sheet.colors[10 + 20 * SIDE], GRASS);

  maps.clear();
  assert.equal(maps.get(7), null);
});

test('where a sheet lies follows from where my marker stands on it', () => {
  // A largest map (scale 4, 2048 across) whose owner stands at -108 -226: the game's grid puts
  // its edges at -2112 and -65, its middle at -1088.
  const sheet = new MapSheet(3);
  sheet.scale = 4;
  const mine = { type: 0, x: 122, z: 107, direction: 0 }; // half pixels from the middle
  const at = { x: -108.5, y: 64, z: -226.3 };
  const b = boundsFrom(sheet, mine, at);
  assert.deepEqual([b.x0, b.x1, b.z0, b.z1, b.cx, b.cz], [-2112, -65, -2112, -65, -1088, -1088]);
  assert.ok(b.off <= 1, 'my own marker agrees with the grid to within a pixel');

  // The smallest map, made on the same spot: 128 across, edges at -192 and -65.
  const small = new MapSheet(1);
  const b0 = boundsFrom(small, { type: 0, x: 39, z: 59, direction: 0 }, at);
  assert.deepEqual([b0.x0, b0.x1, b0.z0, b0.z1], [-192, -65, -320, -193]);

  // Off the sheet, or no marker: no answer.
  assert.equal(boundsFrom(sheet, { type: 6, x: 127, z: 0, direction: 0 }, at), null);
  assert.equal(boundsFrom(sheet, null, at), null);
});

test('with two holders of one map, mine is the marker that agrees with the grid', () => {
  const sheet = new MapSheet(3);
  sheet.scale = 4;
  const other = { type: 0, x: -40, z: 61, direction: 0 }; // someone 1300 blocks west of me
  const mine = { type: 0, x: 122, z: 107, direction: 0 };
  const frame = { type: 1, x: 120, z: 100, direction: 0 };
  sheet.markers = [other, frame, mine];
  const found = locate(sheet, { x: -108.5, y: 64, z: -226.3 });
  assert.equal(found.marker, mine);
  assert.equal(found.bounds.x0, -2112);
  // Standing somewhere no marker accounts for: nothing found.
  sheet.markers = [other, frame];
  assert.equal(locate(sheet, { x: -108.5, y: 64, z: -226.3 }), null);
});

test('a sheet becomes a picture: paper where nothing is drawn, a dot where I stand', async () => {
  const sheet = new MapSheet(5);
  sheet.apply({ itemDamage: 5, scale: 0, locked: false, columns: 2, rows: 1, x: 100, y: 3, data: Buffer.from([WATER, GRASS]) });
  const me = { type: 0, x: 0, z: 0, direction: 0 }; // the middle
  sheet.markers = [me];
  const p = drawSheet(sheet, { zoom: 4, me });
  assert.equal(p.width, SIDE * 4);
  assert.equal(p.rgba.length, p.width * p.height * 4);
  const at = (x, y) => [...p.rgba.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 3)];
  assert.deepEqual(at(100 * 4 + 1, 3 * 4 + 2), [64, 64, 255], 'the water pixel, four across');
  assert.deepEqual(at(101 * 4 + 3, 3 * 4), [109, 153, 48], 'the grass pixel beside it');
  const paper = at(8, 8);
  assert.ok(paper[0] > 180 && paper[2] < paper[0], 'undrawn sheet is paper coloured');
  assert.deepEqual(at(256, 256), [255, 140, 26], 'my marker is orange, in the middle');

  // It goes through the picture writer and comes back the same size.
  const png = await encodePng(p.width, p.height, p.rgba);
  const back = decodePng(png);
  assert.equal(back.width, 512);
  assert.equal(back.height, 512);
});

test('a sheet is told in words', () => {
  const sheet = new MapSheet(3);
  sheet.scale = 4;
  assert.match(describeSheet(sheet), /Map 3: scale 4 of 4, 2048 blocks across, one pixel is 16 blocks\./);
  assert.match(describeSheet(sheet), /Nothing is drawn on it yet\./);
  assert.match(describeSheet(sheet), /cannot tell/);
  assert.match(describeSheet(sheet), /only draws itself while I hold it/);

  sheet.apply({ itemDamage: 3, scale: 4, columns: 4, rows: 2, x: 0, y: 0, data: Buffer.from([WATER, WATER, WATER, WATER, WATER, WATER, GRASS, GRASS]) });
  const bounds = boundsFrom(sheet, { type: 0, x: 122, z: 107, direction: 0 }, { x: -108, y: 64, z: -226 });
  const text = describeSheet(sheet, { bounds, holding: true });
  assert.match(text, /It shows x -2112 to -65, z -2112 to -65 \(middle -1088 -1088\); north is up\./);
  assert.match(text, /Drawn: 0\.0% of the sheet \(water 75%, grass 25%\)\./);
  assert.match(text, /I hold it/);
});
