// Both production Worker and browser builds must parse the same instance TOML at build time.
export function householdToml() {
  return {
    name: "household-toml",
    transform(source: string, id: string) {
      if (id.endsWith("/members.local.toml"))
        return { code: `export default ${JSON.stringify(Bun.TOML.parse(source))};`, map: null };
    },
  };
}

export const householdWorkerBuild = { input: { plugins: [householdToml()] } };
