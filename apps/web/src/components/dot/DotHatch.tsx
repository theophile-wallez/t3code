// oxlint-disable t3code/no-untranslated-copy -- Fork-only feature, English only.
import type { ProjectId } from "@t3tools/contracts";
import { DicesIcon, EggIcon } from "lucide-react";
import { useState } from "react";

import { useProjects } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { DotAvatar } from "./DotAvatar";
import { DOT_HUES, DOT_NAMES, type DotAutonomy } from "./dot.logic";
import { DotAutonomyPicker } from "./DotAutonomy";
import { useDotActions } from "./useDotActions";

const pickName = (not?: string) => {
  const names = DOT_NAMES.filter((name) => name !== not);
  return names[Math.floor(Math.random() * names.length)]!;
};

export function DotHatch() {
  const environmentId = usePrimaryEnvironmentId();
  const projects = useProjects().filter(
    (project) =>
      project.environmentId === environmentId && project.archivedAt == null && !project.isScratch,
  );
  const actions = useDotActions();
  const [name, setName] = useState(() => pickName());
  const [hue, setHue] = useState<string>(DOT_HUES[0].id);
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [instructions, setInstructions] = useState("");
  const [autonomy, setAutonomy] = useState<DotAutonomy>("helper");
  const [hatching, setHatching] = useState(false);
  const project = projects.find((each) => each.id === projectId) ?? projects[0] ?? null;

  const hatch = async () => {
    if (!environmentId || !project || !name.trim() || hatching) return;
    setHatching(true);
    await actions.hatch({
      environmentId,
      projectId: project.id,
      name: name.trim(),
      hue,
      instructions: instructions.trim(),
      autonomy,
      preferredModel: project.defaultModelSelection,
    });
    setHatching(false);
  };

  return (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center gap-6 px-6 py-12">
      <DotAvatar hue={hue} mood={hatching ? "working" : "egg"} size={112} />
      <div className="text-center">
        <h1 className="text-2xl font-semibold tracking-tight">Meet your assistant</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Your own assistant, a text away. It starts work in new sessions, follows what happens in
          your PRs, Slack, mail and calendar, writes messages for you, and only taps you when
          something needs you.
        </p>
      </div>
      <div className="grid w-full gap-4 rounded-2xl border bg-card p-5 shadow-xs/5">
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">Name</span>
          <div className="flex gap-2">
            <Input value={name} onChange={(event) => setName(event.currentTarget.value)} />
            <Button
              variant="outline"
              size="icon"
              aria-label="Pick another name"
              onClick={() => setName(pickName(name))}
            >
              <DicesIcon />
            </Button>
          </div>
        </label>
        <div className="grid gap-1.5">
          <span className="text-xs font-medium">Colour</span>
          <div className="flex gap-2">
            {DOT_HUES.map((each) => (
              <button
                key={each.id}
                type="button"
                aria-label={each.label}
                aria-pressed={hue === each.id}
                onClick={() => setHue(each.id)}
                className={cn(
                  "size-8 cursor-pointer rounded-full outline-hidden ring-offset-2 ring-offset-card transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  hue === each.id && "ring-2 ring-foreground/70",
                )}
                style={{
                  background: `radial-gradient(circle at 38% 32%, ${each.from}, ${each.to})`,
                }}
              />
            ))}
          </div>
        </div>
        <div className="grid gap-1.5">
          <span className="text-xs font-medium">Home project</span>
          <Select
            value={project?.id ?? ""}
            onValueChange={(value) => setProjectId(value as ProjectId)}
          >
            <SelectTrigger size="sm" aria-label="Home project">
              <SelectValue>{project?.title ?? "No project yet"}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {projects.map((each) => (
                <SelectItem key={each.id} value={each.id}>
                  {each.title}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <span className="text-xs text-muted-foreground">
            Where its thread lives and its commands run. It works in the project folder, not a
            worktree, and reads more than it writes.
          </span>
        </div>
        <label className="grid gap-1.5">
          <span className="text-xs font-medium">About you (optional)</span>
          <Textarea
            value={instructions}
            rows={3}
            placeholder="I'm on the platform team. My PRs are in acme/app. Be brief, and never ping me before 9am."
            onChange={(event) => setInstructions(event.currentTarget.value)}
          />
        </label>
        <div className="grid gap-1.5">
          <span className="text-xs font-medium">How much may it do on its own?</span>
          <DotAutonomyPicker value={autonomy} onChange={setAutonomy} />
        </div>
        <Button
          size="lg"
          disabled={!environmentId || !project || !name.trim() || hatching}
          onClick={() => void hatch()}
        >
          <EggIcon />
          {hatching ? `Hatching ${name.trim()}…` : `Hatch ${name.trim() || "your dot"}`}
        </Button>
      </div>
    </div>
  );
}
