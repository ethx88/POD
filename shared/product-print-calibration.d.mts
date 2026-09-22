export type PrintCalibration = {quad:{x:number;y:number}[];displacement?:number;cylindricalArc?:number;cylindricalSag?:number;verticalArc?:number};
export const NEW_PRINT_CALIBRATION: Record<string,Record<'front'|'back',PrintCalibration>>;
export function newPrintZones(): Record<string,Record<'front'|'back',number[]>>;
