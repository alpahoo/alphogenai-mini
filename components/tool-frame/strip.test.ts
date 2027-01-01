import { describe, expect, it } from "vitest";
import { personTone } from "./strip";

describe("colours of the script timeline", () => {
  it("gives each of the first three people a colour of their own", () => {
    expect([0, 1, 2].map(personTone)).toEqual(["on", "off", "third"]);
    expect(personTone(3)).toBe("on");
    expect(personTone(-1)).toBe("on");
  });
});
