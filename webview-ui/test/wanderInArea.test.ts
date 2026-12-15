/**
 * Fork patch 7: an idle character wanders inside its seat's area (or the unzoned
 * floor when its seat has none), not across the whole office.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';

import { beforeAll, test } from 'vitest';

import { OfficeState } from '../src/office/engine/officeState.js';
import type { LoadedAssetData } from '../src/office/layout/furnitureCatalog.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { OfficeLayout } from '../src/office/types.js';
import { TileType } from '../src/office/types.js';

beforeAll(() => {
  const chair: LoadedAssetData['catalog'][number] = {
    id: 'TEST_CHAIR',
    label: 'chair',
    category: 'chairs',
    width: 16,
    height: 16,
    footprintW: 1,
    footprintH: 1,
    isDesk: false,
  };
  assert.ok(buildDynamicCatalog({ catalog: [chair], sprites: { TEST_CHAIR: [['c']] } }));
});

/** Three columns of rooms, 3 tiles wide each: "repo", then unzoned, then "otro". */
function layout(withAreas = true): OfficeLayout {
  const cols = 9;
  const rows = 4;
  const areaTiles: Array<string | null> = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) areaTiles.push(col < 3 ? 'repo' : col < 6 ? null : 'otro');
  }
  return {
    version: 1,
    cols,
    rows,
    tiles: new Array<TileType>(cols * rows).fill(TileType.FLOOR_1),
    furniture: [
      { uid: 'en-repo', type: 'TEST_CHAIR', col: 1, row: 1 },
      { uid: 'comun', type: 'TEST_CHAIR', col: 4, row: 1 },
    ],
    ...(withAreas ? { areas: [{ label: 'repo' }, { label: 'otro' }], areaTiles } : {}),
  } as OfficeLayout;
}

function seated(os: OfficeState, seatId: string) {
  os.addAgent(1, undefined, undefined, seatId, true);
  const ch = os.characters.get(1);
  assert.ok(ch);
  return ch;
}

test('an agent seated in an area wanders only inside that area', () => {
  const os = new OfficeState(layout());
  const tiles = os.wanderTiles(seated(os, 'en-repo'));
  assert.ok(tiles.length > 0);
  assert.ok(tiles.every((t) => t.col < 3));
});

test('an agent in an unzoned seat wanders only the unzoned floor (the shared room)', () => {
  const os = new OfficeState(layout());
  const tiles = os.wanderTiles(seated(os, 'comun'));
  assert.ok(tiles.length > 0);
  assert.ok(tiles.every((t) => t.col >= 3 && t.col < 6));
});

test('without areas it may go anywhere, as upstream', () => {
  const os = new OfficeState(layout(false));
  assert.equal(os.wanderTiles(seated(os, 'en-repo')), os.walkableTiles);
});

test('idle wandering keeps the character in its area', () => {
  const os = new OfficeState(layout());
  const ch = seated(os, 'en-repo');
  os.setAgentActive(1, false);
  for (let i = 0; i < 2000; i++) {
    os.update(0.1);
    assert.ok(ch.tileCol < 3, `left its area at column ${ch.tileCol}`);
  }
});
