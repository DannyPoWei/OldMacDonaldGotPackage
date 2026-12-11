import { MapData } from '../map/MapData';
import { createCourier, stepCourier, type CourierState } from './Courier';
import { emptyInput, type PlayerInput } from './types';

/** 世界快照：房主之後會每秒 20 次把它廣播給房客。 */
export interface WorldSnapshot {
  tick: number;
  time: number;
  couriers: CourierState[];
}

/**
 * 整個遊戲世界的模擬（不含畫面）。
 * 單人模式在本機跑；好友房時只有房主跑這個，房客只送輸入、收快照。
 */
export class World {
  readonly map: MapData;
  tick = 0;
  time = 0;
  readonly couriers: CourierState[] = [];
  private inputs = new Map<string, PlayerInput>();

  constructor(map: MapData) {
    this.map = map;
  }

  addCourier(id: string, name: string, color: string, offsetIndex = 0): CourierState {
    const s = this.map.warehouseSpawn;
    const c = createCourier(id, name, color, s.x + (offsetIndex - 1) * 3, s.z, s.heading);
    this.couriers.push(c);
    return c;
  }

  setInput(playerId: string, input: PlayerInput) {
    this.inputs.set(playerId, input);
  }

  step(dt: number) {
    this.tick++;
    this.time += dt;
    for (const c of this.couriers) {
      stepCourier(c, this.inputs.get(c.id) ?? emptyInput(), this.map, dt);
    }
  }

  snapshot(): WorldSnapshot {
    return { tick: this.tick, time: this.time, couriers: this.couriers };
  }
}
