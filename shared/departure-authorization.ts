export const departureChoices = ["authorized", "unauthorized", "early_closure"] as const;
export type DepartureChoice = (typeof departureChoices)[number];

export function isDepartureChoice(value: unknown): value is DepartureChoice {
  return departureChoices.some(choice => value === choice);
}
