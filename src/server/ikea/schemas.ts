import { z } from 'zod';

/**
 * Contracts for the IKEA web endpoints used by ikea.com's own Favourites app.
 * They are lenient on purpose (unknown fields pass through, optional fields
 * stay optional) and strict only on what TIGO Labs actually relies on. When IKEA
 * changes a relied-upon field, parsing fails loudly with UPSTREAM_CONTRACT.
 */

const itemKey = z.object({ itemNo: z.string(), itemType: z.string() });
const classUnitKey = z.object({ classUnitCode: z.string(), classUnitType: z.string() });

export const purchaseCodeResponse = z.object({
  results: z.array(
    z.object({
      itemNo: z.union([z.string(), z.number()]).transform(String),
      itemQty: z.union([z.string(), z.number()]).transform((v) => Number.parseInt(String(v), 10)),
    }),
  ),
});

const media = z.object({
  typeName: z.string().optional(),
  variants: z.array(z.object({ href: z.string(), quality: z.string().optional() })).optional(),
});

const localised = z.object({
  languageCode: z.string().optional(),
  productName: z.string().optional(),
  productType: z.object({ name: z.string().optional() }).optional(),
  validDesign: z.object({ text: z.string().optional() }).optional(),
  measurements: z
    .object({ referenceMeasurements: z.array(z.object({ metric: z.string().optional() })).optional() })
    .optional(),
  media: z.array(media).optional(),
  packageMeasurements: z
    .array(
      z.object({
        type: z.string(),
        valueMetric: z.union([z.string(), z.number()]).optional(),
        unitMetric: z.string().optional(),
        packNo: z.union([z.number(), z.string()]).optional(),
      }),
    )
    .optional(),
});

const communication = z.object({
  itemKey,
  productNameGlobal: z.string().optional(),
  numberOfPackages: z.number().int().nonnegative().optional(),
  childItems: z.array(z.object({ quantity: z.number().int().positive(), itemKey })).optional(),
  localisedCommunications: z.array(localised).default([]),
});

const salesPrice = z.object({
  itemKey,
  classUnitKey: classUnitKey.optional(),
  salesPrices: z.array(z.object({ type: z.string(), priceInclTax: z.number(), currencyCode: z.string().optional() })),
});

const availability = z.object({
  itemKey,
  classUnitKey,
  availableForCashCarry: z.boolean().optional(),
  buyingOption: z
    .object({
      cashCarry: z
        .object({
          availability: z
            .object({
              quantity: z.number().optional(),
              probability: z.object({ thisDay: z.object({ messageType: z.string().optional() }).optional() }).optional(),
            })
            .optional(),
          range: z.object({ inRange: z.boolean().optional() }).optional(),
        })
        .optional(),
    })
    .optional(),
});

export const salesLocationEntry = z.object({
  type: z.string().optional(),
  division: z.string().optional(),
  recommendationRank: z.number().optional(),
  aisleAndBin: z.object({ aisle: z.string(), bin: z.string() }).optional(),
});

const salesLocation = z.object({
  itemKey,
  classUnitKey,
  salesLocations: z.array(salesLocationEntry).optional(),
  childItems: z.array(z.object({ itemKey, salesLocations: z.array(salesLocationEntry).optional() })).optional(),
});

export const itemMetaResponse = z.object({
  productListData: z.object({
    storeId: z.string().optional(),
    communications: z.array(communication).default([]),
    salesPrices: z.array(salesPrice).default([]),
    availabilities: z.array(availability).default([]),
    salesLocations: z.array(salesLocation).default([]),
  }),
});

export type ItemMetaResponse = z.infer<typeof itemMetaResponse>;
export type ProductListData = ItemMetaResponse['productListData'];
export type SalesLocationEntry = z.infer<typeof salesLocationEntry>;

export const ikeaErrorBody = z.object({
  status: z.number().optional(),
  error: z.object({ type: z.string().optional(), message: z.string().optional() }).optional(),
});
