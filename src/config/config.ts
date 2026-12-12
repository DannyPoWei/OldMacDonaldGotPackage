import raw from './gameConfig.json';

export type ZoneKind =
  | 'industrial' | 'river' | 'residential'
  | 'market' | 'center' | 'school'
  | 'nightmarket' | 'temple' | 'park';

export interface GameConfig {
  sim: { tickRate: number; maxStepsPerFrame: number };
  map: {
    seed: number;
    halfSize: number;
    groundHalfSize: number;
    mainRoadLines: number[];
    mainRoadWidth: number;
    minorRoadWidth: number;
    parkingDepth: number;
    parkingSpotWidth: number;
    sidewalkWidth: number;
    crosswalkWidth: number;
    blockHeight: number;
    minorRoadFractionRange: [number, number];
    oneWayChance: number;
    speedLimitKmh: { ring: number; main: number; minor: number; school: number };
    redLineLengthFromIntersection: number;
    zones: ZoneKind[][];
  };
  trafficLight: { greenSec: number; yellowSec: number; allRedSec: number; offsetStepSec: number };
  bike: {
    maxSpeed: number; reverseMaxSpeed: number; acceleration: number; brakeDeceleration: number;
    coastDeceleration: number; turnRate: number; highSpeedTurnFactor: number;
    boostMultiplier: number; boostSeconds: number; boostRechargeSeconds: number;
    radius: number; mountSeconds: number; mountRange: number; dismountMaxSpeed: number;
    footprintLength: number; footprintWidth: number; parkingTolerance: number;
    /** 撞擊速度（m/s，垂直撞上去的分量）超過就摔車 */ crashImpactSpeed: number; crashSeconds: number;
    /** 以最高速撞上時，人／機車被噴出去的距離（公尺）；越快越遠 */ crashThrow: number; crashBikeThrow: number;
  };
  violations: {
    wrongWaySec: number; sidewalkSec: number; speedingSec: number; speedingOverRatio: number;
    illegalParkingSec: number; redLineParkingSec: number; redLineDistance: number; jaywalkSec: number; laneSplitSec: number;
  };
  fines: Record<string, number>;
  report: {
    witnessRange: number; cancelExtraRange: number; maxWitnesses: number;
    delaySec: Record<'high' | 'medium' | 'low', number>;
    circleRadius: Record<'high' | 'medium' | 'low', number>;
    showSec: Record<'high' | 'medium' | 'low', number>;
    caseExpireSec: number; repeatWindowSec: number;
  };
  police: {
    carMaxSpeed: number; carAcceleration: number; carTurnRate: number; carRadius: number; sirenSpeedBonus: number;
    ticketRange: number; walkSpeedMul: number; ticketFreezeSec: number; protectionSec: number;
    flagrantRange: number; peacePointsPerSec: number; pointsPerCase: number; flagrantBonus: number; repeatBonus: number;
    overloadUnitPoints: number; hitInnocentPenalty: number; sirenHearRange: number; aiSightRange: number; aiStartDelaySec: number;
  };
  pedestrians: { perBlock: Record<ZoneKind, number>; speed: [number, number]; hitSpeed: number; hitRadius: number };
  alert: {
    violationsPerLevel: number; maxLevel: number; speedPerLevel: number; ticketRangePerLevel: number;
    circleShrinkPerLevel: number; aiDelayReducePerLevel: number; aiSightPerLevel: number;
  };
  tow: { redLineDelaySec: number; sidewalkDelaySec: number; normalDelaySec: number; fee: number; yardRange: number };
  ai: {
    medium: AiLevel; high: AiLevel; crowdLimit: number; legalParkSearch: number; names: string[]; colors: string[];
  };
  rivalry: {
    ramImpact: number; ramCooldownSec: number; reportRange: number; reportWindowSec: number; reportsPerRound: number;
    reportReward: number; droppedPickupRange: number;
  };
  knock: { carSpeed: number; bikeSpeed: number; npcSpeed: number; npcScooterByPolice: number; parkedBikeByPolice: number };
  traffic: {
    carRange: [number, number]; scooterRange: [number, number]; retargetSec: number; spawnEverySec: number; spawnAwayFrom: number;
    jamSpacing: number; carSpeedMul: number; scooterSpeedMul: number; accel: number; brake: number;
    carGap: number; scooterGap: number; lookAhead: number; turnSpeed: number; yieldRange: number; yieldPull: number; unstickSec: number;
    jamStartSec: number; jamCount: number; jamRushCount: number; jamMinSec: number; jamMaxSec: number; jamSpeedRatio: number;
    jamMinLength: number; jamQueueSpacing: number; laneSplitSpeed: number;
  };
  items: {
    boxCount: number; respawnSec: number; pickupRange: number; bananaLifeSec: number; bananaRadius: number; bananaSpinSec: number;
    fakeLifeSec: number; fakeStunSec: number; fakeBounce: number;
  };
  cargo: {
    tiers: { weight: number; base: number; name: string; examples: string[] }[];
    bikeLegalLoad: number; bikeMaxLoad: number; bikeSlowPerUnit: number; overloadTurnPenaltyPerUnit: number;
    walkMaxLoad: number; walkSlowPerUnit: number;
  };
  delivery: {
    pointsPerZone: number[]; interactRange: number; interactHoldSec: number; boardSize: number;
    recipientWaitSec: [number, number]; guardChance: number; handGrabRadius: number; orderColors: string[]; urgentColor: string;
    minTripDistance: number; assumedLegalSpeed: number; suggestedOverheadSec: number; onTimeBonusMax: number;
    urgentStartSec: number; urgentIntervalSec: number; urgentMultiplier: number; urgentTimeFactor: number;
    rushHourSec: number; rushHourMultiplier: number; heavyZoneWeights: number[]; normalZoneWeights: number[];
  };
  round: { introSec: number; countdownSec: number; playSec: number };
  walk: { speed: number; sprintMultiplier: number; radius: number; acceleration: number };
  camera: {
    rideDistance: number; rideHeight: number; walkDistance: number; walkHeight: number;
    followSharpness: number; minZoom: number; maxZoom: number; topDownHeight: number; fov: number; rotateSpeed: number;
    /** 鏡頭閃建築（自動拉近）：always 一直閃（v0.5.2 以前）、notWhileDragging 右鍵拖曳時不閃、never 都不閃 */
    buildingAvoid: 'always' | 'notWhileDragging' | 'never'; dragAvoidResumeSec: number;
  };
  minimap: { defaultMeters: number; minMeters: number; maxMeters: number };
}

/** 遊戲設定（來自 gameConfig.json）。程式其他地方一律從這裡讀數值，不要寫死。 */
export const CONFIG = raw as unknown as GameConfig;

export interface AiLevel {
  violateChance: number; speedyChance: number; overloadChance: number; avoidCrowd: boolean; useItems: boolean;
  reportRivals: boolean; ramChance: number; policeDelaySec: number; policeLead: boolean;
}
