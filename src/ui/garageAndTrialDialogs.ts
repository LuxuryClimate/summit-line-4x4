import type { LoadoutItemId, SpecialistRigId } from '../types';
import { GarageStore, LOADOUT_ITEMS, UPGRADE_CATALOG } from '../garage/garageStore';
import { TRIAL_DEFINITIONS } from '../world/trialManager';
import { SPECIALIST_RIGS } from '../vehicles/specialistRigs';

export class GarageDialogController {
  private readonly dialog: HTMLDialogElement;
  private readonly store: GarageStore;
  private readonly cashEl: HTMLElement;
  private readonly xpEl: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly onUpgradesChanged: (refillFuel: boolean) => void;
  private readonly onRigSelect: (rigId: SpecialistRigId) => void;

  constructor(
    dialog: HTMLDialogElement,
    store: GarageStore,
    onUpgradesChanged: (refillFuel: boolean) => void,
    onRigSelect: (rigId: SpecialistRigId) => void
  ) {
    this.dialog = dialog;
    this.store = store;
    this.onUpgradesChanged = onUpgradesChanged;
    this.onRigSelect = onRigSelect;

    this.cashEl = dialog.querySelector('#garage-cash-val')!;
    this.xpEl = dialog.querySelector('#garage-xp-val')!;
    this.listEl = dialog.querySelector('#garage-upgrades-list')!;

    dialog.querySelector('#btn-export-save')?.addEventListener('click', () => {
      const code = this.store.exportCode();
      const input = dialog.querySelector('#garage-sync-code') as HTMLInputElement;
      if (input) input.value = code;
      if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(code);
    });

    dialog.querySelector('#btn-import-save')?.addEventListener('click', () => {
      const input = dialog.querySelector('#garage-sync-code') as HTMLInputElement;
      if (input && this.store.importCode(input.value)) {
        this.render();
        this.onUpgradesChanged(true);
      }
    });
  }

  open(activeRigId?: SpecialistRigId): void {
    this.render(activeRigId);
    this.dialog.showModal();
  }

  render(activeRigId?: SpecialistRigId): void {
    this.cashEl.textContent = `$${this.store.data.cash.toLocaleString()}`;
    this.xpEl.textContent = `${this.store.data.xp.toLocaleString()} XP · ${this.store.data.completedTrials.length} Trials Won`;

    this.listEl.innerHTML = '';

    // Specialist Vehicle Quick Select inside Garage
    const rigBlock = document.createElement('div');
    rigBlock.className = 'garage-cat-block';
    const rigTitle = document.createElement('h3');
    rigTitle.textContent = 'Specialist 4x4 Chassis & Abilities';
    rigBlock.appendChild(rigTitle);

    const rigRow = document.createElement('div');
    rigRow.className = 'garage-cards';
    for (const rig of Object.values(SPECIALIST_RIGS)) {
      const card = document.createElement('div');
      card.className = `upgrade-card ${activeRigId === rig.id ? 'equipped' : ''}`;
      card.innerHTML = `
        <strong>${rig.shortName}</strong>
        <span class="up-desc">${rig.primaryAbilityLabel} · ${rig.secondaryAbilityLabel}</span>
      `;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-sm';
      btn.textContent = activeRigId === rig.id ? 'Active Chassis' : 'Select Chassis';
      btn.addEventListener('click', () => {
        this.onRigSelect(rig.id);
        this.render(rig.id);
      });
      card.appendChild(btn);
      rigRow.appendChild(card);
    }
    rigBlock.appendChild(rigRow);
    this.listEl.appendChild(rigBlock);

    const categories: Array<{ key: string; title: string }> = [
      { key: 'tank', title: 'Gas Tanks & Fuel Capacity Unlocks' },
      { key: 'tires', title: 'Terrain Tire Compounds' },
      { key: 'engine', title: 'Engine & Torque Stages' },
      { key: 'winch', title: 'Winch Systems' },
      { key: 'armor', title: 'Bumpers & Skid Armor' },
      { key: 'lighting', title: 'Night & Cave Lighting' },
    ];

    for (const cat of categories) {
      const items = UPGRADE_CATALOG.filter((u) => u.category === cat.key);
      const block = document.createElement('div');
      block.className = 'garage-cat-block';

      const h3 = document.createElement('h3');
      h3.textContent = cat.title;
      block.appendChild(h3);

      const grid = document.createElement('div');
      grid.className = 'garage-cards';

      for (const item of items) {
        const unlocked = this.store.isUnlocked(item.id);
        const equipped = this.store.isEquipped(item.id);

        const card = document.createElement('div');
        card.className = `upgrade-card ${equipped ? 'equipped' : ''}`;
        card.innerHTML = `
          <strong>${item.name}</strong>
          <span class="up-desc">${item.description}</span>
        `;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = equipped ? 'btn-sm' : 'hud-btn primary';
        btn.dataset.upgradeId = item.id;
        if (equipped) {
          btn.textContent = 'Equipped';
          btn.disabled = true;
        } else if (unlocked) {
          btn.textContent = 'Equip';
        } else {
          btn.textContent = `Buy $${item.cost}`;
          if (this.store.data.cash < item.cost) {
            btn.disabled = true;
          }
        }

        btn.addEventListener('click', () => {
          const res = this.store.purchaseOrEquip(item.id);
          if (res.ok) {
            this.onUpgradesChanged(item.category === 'tank');
            this.render(activeRigId);
          }
        });

        card.appendChild(btn);
        grid.appendChild(card);
      }

      block.appendChild(grid);
      this.listEl.appendChild(block);
    }
  }
}

export class TrialSetupDialogController {
  private readonly dialog: HTMLDialogElement;
  private selectedTrialId: string = TRIAL_DEFINITIONS[0].id;
  private selectedItems: LoadoutItemId[] = ['repair_kit', 'fuel_can', 'air_jack'];

  private readonly trialsListEl: HTMLElement;
  private readonly loadoutGridEl: HTMLElement;
  private readonly counterEl: HTMLElement;

  constructor(
    dialog: HTMLDialogElement,
    onLaunchTrial: (trialId: string, items: LoadoutItemId[]) => void
  ) {
    this.dialog = dialog;
    this.trialsListEl = dialog.querySelector('#trial-routes-list')!;
    this.loadoutGridEl = dialog.querySelector('#trial-loadout-grid')!;
    this.counterEl = dialog.querySelector('#loadout-count-label')!;

    dialog.querySelector('#btn-launch-trial')?.addEventListener('click', () => {
      onLaunchTrial(this.selectedTrialId, [...this.selectedItems]);
      this.dialog.close();
    });
  }

  open(): void {
    this.render();
    this.dialog.showModal();
  }

  private render(): void {
    this.trialsListEl.innerHTML = '';
    for (const tr of TRIAL_DEFINITIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `trial-route-card ${this.selectedTrialId === tr.id ? 'selected' : ''}`;
      btn.dataset.trialId = tr.id;
      btn.innerHTML = `
        <div class="tr-top"><strong>${tr.name}</strong><span class="tr-diff">${tr.difficulty} · $${tr.cashReward}</span></div>
        <div class="tr-desc">${tr.description} <em>(Recommended: ${SPECIALIST_RIGS[tr.recommendedRig].shortName})</em></div>
      `;
      btn.addEventListener('click', () => {
        this.selectedTrialId = tr.id;
        this.render();
      });
      this.trialsListEl.appendChild(btn);
    }

    this.counterEl.textContent = `Selected: ${this.selectedItems.length} / 3 Tactical Items`;
    this.loadoutGridEl.innerHTML = '';
    for (const def of Object.values(LOADOUT_ITEMS)) {
      const active = this.selectedItems.includes(def.id);
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `loadout-pick-card ${active ? 'selected' : ''}`;
      card.dataset.itemId = def.id;
      card.innerHTML = `
        <strong>${def.name} (${def.shortTag})</strong>
        <span>${def.description}</span>
      `;
      card.addEventListener('click', () => {
        if (active) {
          this.selectedItems = this.selectedItems.filter((id) => id !== def.id);
        } else if (this.selectedItems.length < 3) {
          this.selectedItems = [...this.selectedItems, def.id];
        } else {
          this.selectedItems = [...this.selectedItems.slice(1), def.id];
        }
        this.render();
      });
      this.loadoutGridEl.appendChild(card);
    }
  }
}
