import type { SpecialistRigId, SurfaceType } from '../types';

export interface SpecialistRigSpec {
  id: SpecialistRigId;
  shortName: string;
  defaultPaint: number;
  lowRangeRatio: number;
  maxWaterDepthM: number;
  maxSteerDeg: number;
  spotLightMul: number;
  surfaceGripBonus: Partial<Record<SurfaceType, number>>;
  surfaceSinkageMul: Partial<Record<SurfaceType, number>>;
  primaryAbilityLabel: string;
  secondaryAbilityLabel: string;
}

export const SPECIALIST_RIGS: Record<SpecialistRigId, SpecialistRigSpec> = {
  driller: {
    id: 'driller',
    shortName: 'Driller / Dynamiter',
    defaultPaint: 0xd97706,
    lowRangeRatio: 3.15,
    maxWaterDepthM: 1.0,
    maxSteerDeg: 33,
    spotLightMul: 1.0,
    surfaceGripBonus: {
      slickrock: 0.26,
      hardpack: 0.08,
    },
    surfaceSinkageMul: {},
    primaryAbilityLabel: 'Drill & Dynamite Rockslides [E]',
    secondaryAbilityLabel: 'Drill Permanent Winch Pin [R]',
  },
  forestry: {
    id: 'forestry',
    shortName: 'Forestry Chainsaw Rig',
    defaultPaint: 0x15803d,
    lowRangeRatio: 2.85,
    maxWaterDepthM: 1.15,
    maxSteerDeg: 34,
    spotLightMul: 1.0,
    surfaceGripBonus: {
      deep_mud: 0.28,
      wet_clay: 0.24,
    },
    surfaceSinkageMul: {
      deep_mud: 0.52,
      wet_clay: 0.55,
    },
    primaryAbilityLabel: 'Chainsaw & Clear Fallen Pines [E]',
    secondaryAbilityLabel: 'Heavy Timber Winch Assist',
  },
  pioneer: {
    id: 'pioneer',
    shortName: 'Gap & Water Bridge Rig',
    defaultPaint: 0x0284c7,
    lowRangeRatio: 2.9,
    maxWaterDepthM: 1.85,
    maxSteerDeg: 32,
    spotLightMul: 1.0,
    surfaceGripBonus: {
      shallow_water: 0.22,
      deep_water: 0.26,
    },
    surfaceSinkageMul: {
      shallow_water: 0.55,
      deep_water: 0.55,
    },
    primaryAbilityLabel: 'Deploy Folding Gap Bridge [E]',
    secondaryAbilityLabel: 'Snorkel Deep-Ford Ready',
  },
  recon: {
    id: 'recon',
    shortName: 'Cave Recon & Lighting',
    defaultPaint: 0x475569,
    lowRangeRatio: 2.72,
    maxWaterDepthM: 1.05,
    maxSteerDeg: 39,
    spotLightMul: 2.1,
    surfaceGripBonus: {
      deep_snow: 0.22,
      black_ice: 0.22,
    },
    surfaceSinkageMul: {
      deep_snow: 0.65,
    },
    primaryAbilityLabel: 'Precision Scout Trail Line',
    secondaryAbilityLabel: 'Drop Floodlight Beacon [R]',
  },
};
