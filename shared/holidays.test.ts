import { describe, expect, it } from "vitest";
import {
  allHolidays,
  easterSunday,
  holidayMap,
  yearlyHolidays,
} from "./holidays";

describe("yearly holidays", () => {
  it("computes Easter", () => {
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(easterSunday(2027)).toBe("2027-03-28");
    expect(easterSunday(2025)).toBe("2025-04-20");
  });

  it("matches the 2026 proclamation (fixed and movable days)", () => {
    const m = new Map(yearlyHolidays(2026).map((h) => [h.date, h.name]));
    expect(m.get("2026-04-02")).toBe("Maundy Thursday");
    expect(m.get("2026-04-03")).toBe("Good Friday");
    expect(m.get("2026-04-04")).toBe("Black Saturday");
    expect(m.get("2026-08-31")).toBe("National Heroes Day");
    expect(m.get("2026-12-30")).toBe("Rizal Day");
    expect(m.size).toBe(17);
  });

  it("repeats every year and lets HR rename, add and turn off", () => {
    const rows = [
      { date: "2027-02-06", name: "Chinese New Year" },
      { date: "2027-08-21", name: "Ninoy Aquino Day", removed: true },
      { date: "2027-12-24", name: "Christmas Eve (moved)" },
    ];
    const m = holidayMap(rows, "2026-12-17");
    expect(m.get("2028-01-01")).toBe("New Year's Day");
    expect(m.get("2027-02-06")).toBe("Chinese New Year");
    expect(m.has("2027-08-21")).toBe(false);
    expect(m.get("2027-12-24")).toBe("Christmas Eve (moved)");
    const all = allHolidays(rows, "2026-12-17");
    expect(all.find((h) => h.date === "2027-08-21")).toMatchObject({
      yearly: true,
      removed: true,
    });
    expect(all.find((h) => h.date === "2027-02-06")).toMatchObject({
      yearly: false,
    });
  });
});
