import type { LoadoutItemId, TireCompoundId } from '../types';

export type UpgradeCategory = 'tank' | 'tires' | 'engine' | 'winch' | 'armor' | 'lighting';

export interface UpgradeCatalogItem {
  id: string;
  category: UpgradeCategory;
  name: string;
  description: string;
  cost: number;
}

export const UPGRADE_CATALOG: UpgradeCatalogItem[] = [
  // Gas Tanks
  {
    id: 'stock_45',
    category: 'tank',
    name: 'Stock Trail Tank (45 L)',
    description: 'Factory steel tank for valley runs.',
    cost: 0,
  },
  {
    id: 'saddle_80',
    category: 'tank',
    name: 'Overland Saddle Tank (80 L)',
    description: 'Dual-saddle reserve boosts climbing range by +78%.',
    cost: 900,
  },
  {
    id: 'expedition_130',
    category: 'tank',
    name: 'Expedition Fuel Cell (130 L)',
    description: 'Armored long-range cell for summit & deep cave ascents.',
    cost: 2200,
  },
  // Tire Compounds
  {
    id: 'all_terrain',
    category: 'tires',
    name: 'All-Terrain Radial (Stock)',
    description: 'Balanced baseline grip on dirt and gravel.',
    cost: 0,
  },
  {
    id: 'mud_bogger',
    category: 'tires',
    name: 'Deep-Lug Mud Boggers',
    description: '+0.32 mud/clay grip & reduced bog sinkage.',
    cost: 1100,
  },
  {
    id: 'rock_crawler',
    category: 'tires',
    name: 'Sticky Compound Rock Crawlers',
    description: '+0.32 slickrock & boulder slab bite.',
    cost: 1200,
  },
  {
    id: 'chained_winter',
    category: 'tires',
    name: 'Steel-Chained Alpine Tires',
    description: '+0.36 deep snow & black-ice traction.',
    cost: 1400,
  },
  // Engine Tunes
  {
    id: 'stage_1',
    category: 'engine',
    name: 'Stage 1 Stock 4.0L',
    description: 'Reliable factory torque curve.',
    cost: 0,
  },
  {
    id: 'stage_2',
    category: 'engine',
    name: 'Stage 2 Crawler Stroker (+22%)',
    description: 'Stout low-end torque on steep ledges.',
    cost: 1300,
  },
  {
    id: 'stage_3',
    category: 'engine',
    name: 'Stage 3 Turbo Diesel (+45%)',
    description: 'Heavy-pull powerhouse for towing & summit chutes.',
    cost: 2800,
  },
  // Winch Systems
  {
    id: 'winch_steel',
    category: 'winch',
    name: 'Stock Steel Winch (28m)',
    description: 'Standard recovery pull when engine runs.',
    cost: 0,
  },
  {
    id: 'winch_heavy',
    category: 'winch',
    name: 'Twin-Motor Synthetic (36m)',
    description: '1.45x pull force & extended 36m cable reach.',
    cost: 1200,
  },
  {
    id: 'winch_auto_battery',
    category: 'winch',
    name: 'Autonomous Battery Winch (42m)',
    description: '1.75x pull & operates even when rolled or stalled!',
    cost: 2600,
  },
  // Skid Armor
  {
    id: 'stock_skid',
    category: 'armor',
    name: 'Standard Frame Bumpers',
    description: 'Stock mounting bolts (normal crash shear).',
    cost: 0,
  },
  {
    id: 'skid_armor',
    category: 'armor',
    name: 'Heavy Rock Sliders & Skid Plates',
    description: '-55% breakaway crash & drop-kit loss chance.',
    cost: 950,
  },
  // Lighting
  {
    id: 'stock_halogen',
    category: 'lighting',
    name: 'Factory Halogen Pods',
    description: 'Standard trail beams.',
    cost: 0,
  },
  {
    id: 'heavy_led_bar',
    category: 'lighting',
    name: 'High-Output LED Light Bar',
    description: '1.7x beam range for night climbs & dark caves.',
    cost: 800,
  },
];

export interface LoadoutItemDef {
  id: LoadoutItemId;
  name: string;
  shortTag: string;
  uses: number;
  description: string;
}

export const LOADOUT_ITEMS: Record<LoadoutItemId, LoadoutItemDef> = {
  repair_kit: {
    id: 'repair_kit',
    name: 'Field Repair Kit',
    shortTag: 'REPAIR',
    uses: 2,
    description: 'Reattaches broken lights, bumper & snorkel mid-trail.',
  },
  fuel_can: {
    id: 'fuel_can',
    name: 'Extra Fuel Jerry Can',
    shortTag: 'FUEL +35L',
    uses: 1,
    description: 'Pours +35 L of gasoline/diesel into tank mid-climb.',
  },
  dynamite_pack: {
    id: 'dynamite_pack',
    name: 'Extra Dynamite Pack',
    shortTag: 'BLAST +3',
    uses: 3,
    description: 'Grants emergency rock-clearing blast charges.',
  },
  winch_pins: {
    id: 'winch_pins',
    name: 'Drilled Winch Pin Bundle',
    shortTag: 'PINS +4',
    uses: 4,
    description: 'Deploys instant anchor pins on bare rock/ice faces.',
  },
  traction_boards: {
    id: 'traction_boards',
    name: 'Traction Recovery Boards',
    shortTag: 'BOARDS',
    uses: 2,
    description: 'Drops high-grip recovery mats under tires in mud/ice.',
  },
  air_jack: {
    id: 'air_jack',
    name: 'Inflatable Roll Air Jack',
    shortTag: 'AIR JACK',
    uses: 1,
    description: 'Solo pneumatic bag to upright a rolled 4x4 once.',
  },
  cave_flares: {
    id: 'cave_flares',
    name: 'Cave Floodlight Flares',
    shortTag: 'FLARES x4',
    uses: 4,
    description: 'Tosses bright beacons along dark trails & caves.',
  },
  snatch_block: {
    id: 'snatch_block',
    name: 'Snatch Block Winch Pulley',
    shortTag: '1.8x PULL',
    uses: 1,
    description: 'Doubles mechanical winch leverage for the trial.',
  },
};

export interface GarageSaveData {
  cash: number;
  xp: number;
  unlockedIds: string[];
  equipped: Record<UpgradeCategory, string>;
  completedTrials: string[];
  unlockedShortcuts: string[];
}

export interface EquippedUpgradeStats {
  fuelCapacityLiters: number;
  tireCompound: TireCompoundId;
  engineTorqueMul: number;
  winchPullMul: number;
  winchMaxRangeM: number;
  autonomousWinch: boolean;
  skidArmorProtection: number;
  lightBoostMul: number;
}

const STORAGE_KEY = 'summit4x4_garage_v1';

function defaultSave(): GarageSaveData {
  return {
    cash: 2400,
    xp: 0,
    unlockedIds: ['stock_45', 'all_terrain', 'stage_1', 'winch_steel', 'stock_skid', 'stock_halogen'],
    equipped: {
      tank: 'stock_45',
      tires: 'all_terrain',
      engine: 'stage_1',
      winch: 'winch_steel',
      armor: 'stock_skid',
      lighting: 'stock_halogen',
    },
    completedTrials: [],
    unlockedShortcuts: [],
  };
}

/** Persistent player garage economy, upgrade unlocks, and trial progression. */
export class GarageStore {
  data: GarageSaveData;

  constructor() {
    this.data = this.load();
  }

  private load(): GarageSaveData {
    const base = defaultSave();
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw) as Partial<GarageSaveData>;
      return {
        cash: typeof parsed.cash === 'number' ? parsed.cash : base.cash,
        xp: typeof parsed.xp === 'number' ? parsed.xp : base.xp,
        unlockedIds: Array.isArray(parsed.unlockedIds)
          ? Array.from(new Set([...base.unlockedIds, ...parsed.unlockedIds]))
          : base.unlockedIds,
        equipped: { ...base.equipped, ...(parsed.equipped ?? {}) },
        completedTrials: Array.isArray(parsed.completedTrials) ? parsed.completedTrials : [],
        unlockedShortcuts: Array.isArray(parsed.unlockedShortcuts) ? parsed.unlockedShortcuts : [],
      };
    } catch {
      return base;
    }
  }

  save(): void {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
    } catch {
      // Ignore storage quota / private mode issues
    }
  }

  isUnlocked(id: string): boolean {
    return this.data.unlockedIds.includes(id);
  }

  isEquipped(id: string): boolean {
    const item = UPGRADE_CATALOG.find((u) => u.id === id);
    if (!item) return false;
    return this.data.equipped[item.category] === id;
  }

  purchaseOrEquip(id: string): { ok: boolean; message: string } {
    const item = UPGRADE_CATALOG.find((u) => u.id === id);
    if (!item) return { ok: false, message: 'Unknown upgrade' };

    if (!this.isUnlocked(id)) {
      if (this.data.cash < item.cost) {
        return { ok: false, message: `Need $${item.cost - this.data.cash} more Cash` };
      }
      this.data.cash -= item.cost;
      this.data.unlockedIds.push(id);
    }

    this.data.equipped[item.category] = id;
    this.save();
    return { ok: true, message: `Equipped ${item.name}` };
  }

  awardTrialCompletion(trialId: string, cash: number, xp: number): void {
    this.data.cash += cash;
    this.data.xp += xp;
    if (!this.data.completedTrials.includes(trialId)) {
      this.data.completedTrials.push(trialId);
    }
    this.save();
  }

  unlockShortcut(shortcutId: string): boolean {
    if (this.data.unlockedShortcuts.includes(shortcutId)) return false;
    this.data.unlockedShortcuts.push(shortcutId);
    this.save();
    return true;
  }

  getEquippedStats(): EquippedUpgradeStats {
    const tank = this.data.equipped.tank;
    const fuelCapacityLiters =
      tank === 'expedition_130' ? 130 : tank === 'saddle_80' ? 80 : 45;

    const eng = this.data.equipped.engine;
    const engineTorqueMul = eng === 'stage_3' ? 1.45 : eng === 'stage_2' ? 1.22 : 1.0;

    const winch = this.data.equipped.winch;
    const winchPullMul =
      winch === 'winch_auto_battery' ? 1.75 : winch === 'winch_heavy' ? 1.45 : 1.0;
    const winchMaxRangeM =
      winch === 'winch_auto_battery' ? 42 : winch === 'winch_heavy' ? 36 : 28;
    const autonomousWinch = winch === 'winch_auto_battery';

    const skidArmorProtection = this.data.equipped.armor === 'skid_armor' ? 0.55 : 0.0;
    const lightBoostMul = this.data.equipped.lighting === 'heavy_led_bar' ? 1.7 : 1.0;

    return {
      fuelCapacityLiters,
      tireCompound: (this.data.equipped.tires as TireCompoundId) || 'all_terrain',
      engineTorqueMul,
      winchPullMul,
      winchMaxRangeM,
      autonomousWinch,
      skidArmorProtection,
      lightBoostMul,
    };
  }

  exportCode(): string {
    return btoa(unescape(encodeURIComponent(JSON.stringify(this.data))));
  }

  importCode(code: string): boolean {
    try {
      const json = decodeURIComponent(escape(atob(code.trim())));
      const parsed = JSON.parse(json) as GarageSaveData;
      if (typeof parsed.cash !== 'number' || !parsed.equipped) return false;
      this.data = parsed;
      this.save();
      return true;
    } catch {
      return false;
    }
  }
}
