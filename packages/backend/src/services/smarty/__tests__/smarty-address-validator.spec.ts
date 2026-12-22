import SmartySDK from "smartystreets-javascript-sdk";
import { describe, expect, test, vi } from "vitest";

import type { Address } from "../../../types/address.js";
import { SmartyAddressValidator, type SmartyClientFactory } from "../smarty-address-validator.js";

type Batch = InstanceType<typeof SmartySDK.core.Batch>;
type Lookup = InstanceType<typeof SmartySDK.usStreet.Lookup>;

function address(line1: string): Address {
  return { line1, city: "Austin", state: "TX", postalCode: "78701", countryCode: "US" };
}

function candidate(deliveryLine1: string) {
  return new SmartySDK.usStreet.Candidate({
    delivery_line_1: deliveryLine1,
    components: { city_name: "AUSTIN", state_abbreviation: "TX", zipcode: "78701" },
  });
}

const credentials = async () => ({ authId: "auth-id", authToken: "auth-token" });

describe("SmartyAddressValidator", () => {
  test("includes Smarty’s coordinate and maps its precision class", async () => {
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      (batch.getByIndex(0) as Lookup).result.push(
        new SmartySDK.usStreet.Candidate({
          delivery_line_1: "1 MAIN STREET",
          components: { city_name: "AUSTIN", state_abbreviation: "TX", zipcode: "78701" },
          metadata: { latitude: 30.27, longitude: -97.74, precision: "Zip9" },
        }),
      );
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));

    const [result] = await validator.validate([address("1 Main St")]);

    expect(result?.location).toEqual({ lat: 30.27, lng: -97.74, score: 100, precision: "postal" });
  });

  test("maps a rooftop match to the rooftop class", async () => {
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      (batch.getByIndex(0) as Lookup).result.push(
        new SmartySDK.usStreet.Candidate({
          delivery_line_1: "1 MAIN STREET",
          components: { city_name: "AUSTIN", state_abbreviation: "TX", zipcode: "78701" },
          metadata: { latitude: 30.27, longitude: -97.74, precision: "Rooftop" },
        }),
      );
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));

    const [result] = await validator.validate([address("1 Main St")]);

    expect(result?.location).toEqual({ lat: 30.27, lng: -97.74, score: 100, precision: "rooftop" });
  });

  test("omits the location when Smarty returns no coordinate", async () => {
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      (batch.getByIndex(0) as Lookup).result.push(candidate("1 MAIN STREET"));
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));

    const [result] = await validator.validate([address("1 Main St")]);

    expect(result?.location).toBeUndefined();
    expect(result?.status).toBe("verified");
  });

  test("marks an incomplete candidate as unverified rather than trusting a partial address", async () => {
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      (batch.getByIndex(0) as Lookup).result.push(
        new SmartySDK.usStreet.Candidate({
          delivery_line_1: "1 MAIN STREET",
          components: { state_abbreviation: "TX", zipcode: "78701" },
        }),
      );
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));

    await expect(validator.validate([address("1 Main St")])).resolves.toEqual([
      { status: "unverified" },
    ]);
  });

  test("appends the plus-four code to the normalized postal code", async () => {
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      (batch.getByIndex(0) as Lookup).result.push(
        new SmartySDK.usStreet.Candidate({
          delivery_line_1: "1 MAIN STREET",
          components: { city_name: "AUSTIN", state_abbreviation: "TX", zipcode: "78701", plus4_code: "1234" },
        }),
      );
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));

    const [result] = await validator.validate([address("1 Main St")]);

    /* An added ZIP+4 is not a correction: Smarty sends no footnote for it. */
    expect(result?.status).toBe("verified");
    expect(result?.normalizedAddress?.postalCode).toBe("78701-1234");
  });

  test("sends one batch and returns a result per input, in order", async () => {
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      (batch.getByIndex(0) as Lookup).result.push(candidate("1 MAIN STREET"));
      (batch.getByIndex(1) as Lookup).result.push(candidate("2 Second St"));
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));

    const results = await validator.validate([address("1 Main St"), address("2 Second St")]);

    expect(send).toHaveBeenCalledTimes(1);
    expect(results.map((result) => result.status)).toEqual(["verified", "verified"]);
  });

  test("splits work into batches of at most 100 lookups", async () => {
    const sizes: number[] = [];
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      sizes.push(batch.length());
      for (const lookup of batch.lookups) {
        (lookup as Lookup).result.push(candidate((lookup as Lookup).street ?? ""));
      }
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));
    const addresses = Array.from({ length: 230 }, (_value, index) => address(`${index} Main St`));

    const results = await validator.validate(addresses);

    expect(sizes).toEqual([100, 100, 30]);
    expect(results).toHaveLength(230);
  });

  test("reports the running total as each batch comes back", async () => {
    const send = vi.fn(async (batch: Batch): Promise<void> => {
      for (const lookup of batch.lookups) {
        (lookup as Lookup).result.push(candidate((lookup as Lookup).street ?? ""));
      }
    });
    const validator = new SmartyAddressValidator(credentials, () => ({ send }));
    const addresses = Array.from({ length: 230 }, (_value, index) => address(`${index} Main St`));
    const reported: number[] = [];

    await validator.validate(addresses, (completed) => reported.push(completed));

    expect(reported).toEqual([100, 200, 230]);
  });

  test("marks addresses without candidates as unverified", async () => {
    const validator = new SmartyAddressValidator(credentials, () => ({
      send: async (): Promise<void> => undefined,
    }));

    await expect(validator.validate([address("1 Main St")])).resolves.toEqual([
      { status: "unverified" },
    ]);
  });

  test("skips the request and requires both credentials", async () => {
    const createClient = vi.fn<SmartyClientFactory>();
    const validator = new SmartyAddressValidator(async () => undefined, createClient);

    await expect(validator.validate([address("1 Main St")])).rejects.toThrow(
      "Add your Smarty secret key in Settings before running checks.",
    );
    expect(createClient).not.toHaveBeenCalled();
    await expect(validator.validate([])).resolves.toEqual([]);
  });

  test("wraps SDK failures without exposing provider details", async () => {
    const validator = new SmartyAddressValidator(credentials, () => ({
      send: async (): Promise<void> => {
        throw new Error("low-level failure");
      },
    }));

    await expect(validator.validate([address("1 Main St")])).rejects.toThrow(
      "Smarty could not verify the addresses. Check the credentials and connection, then try again.",
    );
  });

  describe("decides corrected from Smarty's footnotes", () => {
    function harlan(postalCode: string): Address {
      return { line1: "112 Railroad St", city: "Harlan", state: "KY", postalCode, countryCode: "US" };
    }

    function harlanCandidate(footnotes?: string) {
      return new SmartySDK.usStreet.Candidate({
        delivery_line_1: "112 Railroad St",
        components: { city_name: "Harlan", state_abbreviation: "KY", zipcode: "40831", plus4_code: "2361" },
        ...(footnotes === undefined ? {} : { analysis: { footnotes } }),
      });
    }

    async function validateOne(input: Address, returned: InstanceType<typeof SmartySDK.usStreet.Candidate>) {
      const send = vi.fn(async (batch: Batch): Promise<void> => {
        (batch.getByIndex(0) as Lookup).result.push(returned);
      });
      const [result] = await new SmartyAddressValidator(credentials, () => ({ send })).validate([input]);
      return result;
    }

    test("a wrong ZIP (A#) is corrected and names the ZIP change", async () => {
      const result = await validateOne(harlan("48187"), harlanCandidate("A#"));

      expect(result?.status).toBe("corrected");
      expect(result?.corrections).toEqual(["ZIP 48187 → 40831"]);
    });

    test("only an added ZIP+4 is verified, not corrected", async () => {
      const result = await validateOne(harlan("40831"), harlanCandidate());

      expect(result?.status).toBe("verified");
      expect(result?.corrections).toBeUndefined();
      expect(result?.normalizedAddress?.postalCode).toBe("40831-2361");
    });

    test("standardized abbreviations (N#) alone are verified, not corrected", async () => {
      const typed: Address = {
        line1: "48720 Hanford Road",
        city: "Canton",
        state: "MI",
        postalCode: "48187",
        countryCode: "US",
      };
      const returned = new SmartySDK.usStreet.Candidate({
        delivery_line_1: "48720 Hanford Rd",
        components: { city_name: "Canton", state_abbreviation: "MI", zipcode: "48187", plus4_code: "5419" },
        analysis: { footnotes: "N#" },
      });

      const result = await validateOne(typed, returned);

      expect(result?.status).toBe("verified");
    });

    test("a street spelling fix (M#) names the street change", async () => {
      const typed: Address = { ...harlan("40831"), line1: "112 Railraod St" };

      const result = await validateOne(typed, harlanCandidate("M#N#"));

      expect(result?.status).toBe("corrected");
      expect(result?.corrections).toEqual(["street 112 Railraod St → 112 Railroad St"]);
    });

    test("a city spelling fix (B#) names the city change", async () => {
      const typed: Address = { ...harlan("40831"), city: "Harln" };

      const result = await validateOne(typed, harlanCandidate("B#"));

      expect(result?.status).toBe("corrected");
      expect(result?.corrections).toEqual(["city Harln → Harlan"]);
    });

    test("several fixes are all named, street then city then ZIP", async () => {
      const typed: Address = { ...harlan("48187"), line1: "112 Railraod St", city: "Harln" };

      const result = await validateOne(typed, harlanCandidate("A#B#M#"));

      expect(result?.corrections).toEqual([
        "street 112 Railraod St → 112 Railroad St",
        "city Harln → Harlan",
        "ZIP 48187 → 40831",
      ]);
    });
  });
});
