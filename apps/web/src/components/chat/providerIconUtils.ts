import type { ProviderDriverKind } from "@t3tools/contracts";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";

export type ModelEsque = {
  slug: string;
  name: string;
  shortName?: string | undefined;
  subProvider?: string | undefined;
  aliases?: ReadonlyArray<string> | undefined;
  isDefault?: boolean | undefined;
  badge?: "new" | undefined;
  isLegacy?: boolean | undefined;
  isUnavailable?: boolean | undefined;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripLeadingQualifier(value: string, qualifier: string | null | undefined): string {
  const trimmedQualifier = qualifier?.trim();
  if (!trimmedQualifier) {
    return value;
  }

  // Require whitespace around `-` so hyphenated model IDs like `mistral-large-2512` stay intact.
  const pattern = new RegExp(
    `^${escapeRegExp(trimmedQualifier)}(?:\\s*[.:/]\\s*|\\s+-\\s+|\\s+)`,
    "iu",
  );
  return value.replace(pattern, "").trim() || value;
}

export function getModelSlugQualifier(slug: string, subProvider: string | undefined): string {
  const trimmedSubProvider = subProvider?.trim();
  if (!trimmedSubProvider) {
    return slug;
  }

  const pattern = new RegExp(`^${escapeRegExp(trimmedSubProvider)}[/:]`, "iu");
  return slug.replace(pattern, "").trim() || slug;
}

export type ModelDisambiguationCandidate = {
  readonly key: string;
  readonly instanceId: string;
  readonly instanceDisplayName: string;
  readonly slug: string;
  readonly name: string;
  readonly subProvider?: string | undefined;
};

/**
 * Resolves per-row qualifiers when distinct models would otherwise render identical labels:
 * intra-instance aliases (same display name and sub-provider, different slugs) surface their
 * slug qualifier; cross-instance collisions among visible rows surface the provider instance name.
 */
export function resolveModelRowDisambiguation(
  allModels: ReadonlyArray<ModelDisambiguationCandidate>,
  visibleModels: ReadonlyArray<ModelDisambiguationCandidate>,
): {
  readonly disambiguatorByKey: ReadonlyMap<string, string>;
  readonly providerSubtitleByKey: ReadonlyMap<string, string>;
} {
  const disambiguatorByKey = new Map<string, string>();
  const intraGroups = new Map<
    string,
    Array<{ readonly model: ModelDisambiguationCandidate; readonly displayName: string }>
  >();

  for (const model of allModels) {
    const displayName = getDisplayModelName(model);
    const groupKey = `${model.instanceId}\0${displayName.toLowerCase()}\0${(model.subProvider ?? "").trim().toLowerCase()}`;
    const group = intraGroups.get(groupKey);
    if (group) {
      group.push({ model, displayName });
    } else {
      intraGroups.set(groupKey, [{ model, displayName }]);
    }
  }

  for (const group of intraGroups.values()) {
    if (group.length < 2) continue;
    const qualifiers = group.map(({ model }) =>
      getModelSlugQualifier(model.slug, model.subProvider),
    );
    const qualifierCounts = new Map<string, number>();
    for (const qualifier of qualifiers) {
      const normalized = qualifier.toLowerCase();
      qualifierCounts.set(normalized, (qualifierCounts.get(normalized) ?? 0) + 1);
    }
    for (const [index, entry] of group.entries()) {
      const qualifier = qualifiers[index]!;
      const candidate =
        qualifierCounts.get(qualifier.toLowerCase()) === 1 ? qualifier : entry.model.slug;
      if (candidate.toLowerCase() !== entry.displayName.toLowerCase()) {
        disambiguatorByKey.set(entry.model.key, candidate);
      }
    }
  }

  const providerSubtitleByKey = new Map<string, string>();
  const crossGroups = new Map<
    string,
    { readonly instanceIds: Set<string>; readonly models: Array<ModelDisambiguationCandidate> }
  >();

  for (const model of visibleModels) {
    const displayName = getDisplayModelName(model);
    const disambiguator = disambiguatorByKey.get(model.key);
    const fullLabel = disambiguator ? `${displayName} (${disambiguator})` : displayName;
    const groupKey = `${fullLabel.toLowerCase()}\0${(model.subProvider ?? "").trim().toLowerCase()}`;
    const group = crossGroups.get(groupKey);
    if (group) {
      group.instanceIds.add(model.instanceId);
      group.models.push(model);
    } else {
      crossGroups.set(groupKey, {
        instanceIds: new Set([model.instanceId]),
        models: [model],
      });
    }
  }

  for (const group of crossGroups.values()) {
    if (group.instanceIds.size < 2) continue;
    for (const model of group.models) {
      const instanceName = model.instanceDisplayName.trim();
      const subProvider = model.subProvider?.trim();
      if (!instanceName) continue;
      if (!subProvider) {
        providerSubtitleByKey.set(model.key, instanceName);
      } else if (instanceName.toLowerCase() !== subProvider.toLowerCase()) {
        providerSubtitleByKey.set(model.key, `${instanceName} · ${subProvider}`);
      }
    }
  }

  return { disambiguatorByKey, providerSubtitleByKey };
}

export function getDisplayModelName(
  model: ModelEsque,
  options?: { preferShortName?: boolean },
): string {
  const name = options?.preferShortName && model.shortName ? model.shortName : model.name;
  return stripLeadingQualifier(name, model.subProvider);
}

export function getTriggerDisplayModelName(
  model: ModelEsque,
  driverKind: ProviderDriverKind | null | undefined,
): string {
  const shortName = resolveModelShortName(model, driverKind);
  return getDisplayModelName({ ...model, shortName }, { preferShortName: true });
}
