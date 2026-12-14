import { memo, useCallback, useEffect, useRef, useState } from "react";
import { BotAvatar } from "./BotAvatar";
import { Banner } from "@astryxdesign/core/Banner";
import { Card } from "@astryxdesign/core/Card";
import { ClickableCard } from "@astryxdesign/core/ClickableCard";
import { Button } from "@astryxdesign/core/Button";
import { Badge } from "@astryxdesign/core/Badge";
import { TextInput } from "@astryxdesign/core/TextInput";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { Bot, Brain, ChevronRight, FolderOpen, Plus, Search, Server, Terminal } from "lucide-react";
import { api } from "../api";
import type { BotProfile, MemoryItem } from "../types";

export const HubView = memo(function HubView({
  active,
  bots,
  activeBotId,
  onSelectBot,
  onOpenAddBot,
  onOpenFiles,
  onOpenTerminal,
  onOpenServer,
}: {
  active: boolean;
  bots: BotProfile[];
  activeBotId: string;
  onSelectBot: (bot: BotProfile) => void;
  onOpenAddBot: () => void;
  onOpenFiles: () => void;
  onOpenTerminal: () => void;
  onOpenServer: () => void;
}) {
  const [section, setSection] = useState("memory");
  const [query, setQuery] = useState("");
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [loadingMem, setLoadingMem] = useState(false);
  const [memError, setMemError] = useState<string | null>(null);
  const loadedOnceRef = useRef(false);
  const ctrlRef = useRef<AbortController | null>(null);

  const loadMemories = useCallback(async (q = "") => {
    ctrlRef.current?.abort();
    const ctrl = new AbortController();
    ctrlRef.current = ctrl;
    setLoadingMem(true);
    setMemError(null);
    try {
      const res = await api.getMemories(q, ctrl.signal);
      if (ctrl.signal.aborted) return;
      loadedOnceRef.current = true;
      setMemories(res.memories || []);
      if (res.error) setMemError(res.error);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      setMemError(err instanceof Error ? err.message : "Could not load memories");
    } finally {
      if (!ctrl.signal.aborted) setLoadingMem(false);
    }
  }, []);

  useEffect(() => {
    if (active && section === "memory" && !loadedOnceRef.current) {
      void loadMemories("");
    }
  }, [active, section, loadMemories]);

  useEffect(() => () => ctrlRef.current?.abort(), []);

  return (
    <div className="jord-scroll-page jord-hub-page">
      <VStack gap={4}>
        <VStack gap={2}>
          <Heading level={2}>Hermes Hub</Heading>
          <SegmentedControl
            label="Hub sections"
            value={section}
            onChange={setSection}
            layout="fill"
          >
            <SegmentedControlItem value="memory" label="Memory" icon={<Brain size={14} />} />
            <SegmentedControlItem value="bots" label="Bots" icon={<Bot size={14} />} />
            <SegmentedControlItem value="tools" label="System" icon={<Terminal size={14} />} />
          </SegmentedControl>
        </VStack>

        {section === "memory" ? (
          <VStack gap={3}>
            <HStack gap={2} align="end">
              <div style={{ flex: 1 }}>
                <TextInput
                  type="search"
                  label="Search Hindsight memory"
                  isLabelHidden
                  placeholder="Search Hindsight memories…"
                  value={query}
                  onChange={(v) => setQuery(v)}
                  startIcon={<Search size={16} />}
                  hasClear
                  onEnter={() => void loadMemories(query)}
                />
              </div>
              <Button
                label="Search"
                variant="primary"
                size="md"
                isLoading={loadingMem}
                onClick={() => void loadMemories(query)}
              />
            </HStack>

            {memError ? <Banner status="error" title="Memory unavailable" description={memError} /> : null}

            {loadingMem ? (
              <VStack gap={2} align="stretch">
                {[0, 1, 2].map((i) => (
                  <Card key={i} padding={3}>
                    <VStack gap={2}>
                      <Skeleton width="90%" height={14} index={i * 2} />
                      <Skeleton width="62%" height={14} index={i * 2 + 1} />
                    </VStack>
                  </Card>
                ))}
              </VStack>
            ) : memories.length === 0 ? (
              <EmptyState
                title={query ? "No matching memories" : "No memories yet"}
                description="Hindsight facts and context recalled by Hermes appear here."
                icon={<Brain size={26} />}
              />
            ) : (
              <VStack gap={2}>
                {memories.map((m, idx) => (
                  <Card key={m.id || idx} padding={3}>
                    <VStack gap={2}>
                      <Text style={{ overflowWrap: "anywhere" }}>
                        {m.text || m.fact || m.content || JSON.stringify(m)}
                      </Text>
                      {m.type || m.context ? (
                        <HStack gap={1.5} wrap="wrap">
                          {m.type ? <Badge label={m.type} variant="info" /> : null}
                          {m.context ? <Badge label={m.context} variant="neutral" /> : null}
                        </HStack>
                      ) : null}
                    </VStack>
                  </Card>
                ))}
              </VStack>
            )}
          </VStack>
        ) : section === "bots" ? (
          <VStack gap={3}>
            <HStack justify="between" align="center">
              <Text type="supporting" color="secondary">
                {bots.length} configured profiles
              </Text>
              <Button
                label="Add bot"
                variant="primary"
                size="sm"
                icon={<Plus size={14} />}
                onClick={onOpenAddBot}
              />
            </HStack>

            <VStack gap={2}>
              {bots.map((bot) => {
                const selected = bot.id === activeBotId;
                return (
                  <ClickableCard
                    key={bot.id}
                    label={`Switch to ${bot.name}`}
                    padding={3}
                    onClick={() => onSelectBot(bot)}
                  >
                    <HStack gap={3} align="center">
                      <BotAvatar bot={bot} size={36} still />
                      <VStack gap={0.5} style={{ flex: 1, minWidth: 0 }}>
                        <HStack gap={2} align="center">
                          <Text weight="semibold">{bot.name}</Text>
                          {selected ? <Badge label="Active" variant="success" /> : null}
                        </HStack>
                        <Text type="supporting" color="secondary">
                          {bot.role}
                        </Text>
                      </VStack>
                      <Badge label={bot.engine} variant="neutral" />
                      <ChevronRight size={16} />
                    </HStack>
                  </ClickableCard>
                );
              })}
            </VStack>
          </VStack>
        ) : (
          <VStack gap={2}>
            <ClickableCard label="Remote files browser" padding={4} onClick={onOpenFiles}>
              <HStack gap={3} align="center">
                <FolderOpen size={20} />
                <VStack gap={0.5} style={{ flex: 1 }}>
                  <Text weight="semibold">Files</Text>
                  <Text type="supporting" color="secondary">
                    Inspect files on ~
                  </Text>
                </VStack>
                <ChevronRight size={16} />
              </HStack>
            </ClickableCard>

            <ClickableCard label="Remote terminal" padding={4} onClick={onOpenTerminal}>
              <HStack gap={3} align="center">
                <Terminal size={20} />
                <VStack gap={0.5} style={{ flex: 1 }}>
                  <Text weight="semibold">Terminal</Text>
                  <Text type="supporting" color="secondary">
                    Run shell commands on your VPS
                  </Text>
                </VStack>
                <ChevronRight size={16} />
              </HStack>
            </ClickableCard>

            <ClickableCard label="Bridge connection settings" padding={4} onClick={onOpenServer}>
              <HStack gap={3} align="center">
                <Server size={20} />
                <VStack gap={0.5} style={{ flex: 1 }}>
                  <Text weight="semibold">Server connection</Text>
                  <Text type="supporting" color="secondary">
                    Private bridge URL and reconnect
                  </Text>
                </VStack>
                <ChevronRight size={16} />
              </HStack>
            </ClickableCard>
          </VStack>
        )}
      </VStack>
    </div>
  );
});
