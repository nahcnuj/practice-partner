// Stand-in for @hatch/space-sdk/fields in the static build. In the
// Space, actionFields() is a compile-time macro that turns the
// server action schemas into input attributes (maxLength and the
// like). The static build has no server schema to read, so every
// field resolves to no extra attributes; App.tsx still enforces the
// same limits in its own handlers (memo trimming, meter choices).

type FieldBag = Record<string, Record<string, Record<string, never>>>;

export function actionFields<T = unknown>(): FieldBag {
  const empty: Record<string, never> = {};
  return new Proxy(
    {},
    {
      get: () =>
        new Proxy(
          {},
          {
            get: () => empty,
          },
        ),
    },
  ) as FieldBag;
}
