import { memo, useState } from "react";
import { Card } from "@astryxdesign/core/Card";
import { Button } from "@astryxdesign/core/Button";
import { Badge } from "@astryxdesign/core/Badge";
import { MetadataList, MetadataListItem } from "@astryxdesign/core/MetadataList";
import { Switch } from "@astryxdesign/core/Switch";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { VStack } from "@astryxdesign/core/VStack";
import { HStack } from "@astryxdesign/core/HStack";
import { Heading } from "@astryxdesign/core/Heading";
import { Text } from "@astryxdesign/core/Text";
import { useToast } from "@astryxdesign/core/Toast";
import { Clock, Play, RefreshCw } from "lucide-react";
import { api } from "../api";
import type { RoutineItem } from "../types";

export const RoutinesView = memo(function RoutinesView({
  routines,
  onRefresh,
}: {
  routines: RoutineItem[];
  onRefresh: () => Promise<void>;
}) {
  const showToast = useToast();
  const [busyIds, setBusyIds] = useState<Set<string>>(() => new Set());
  const [expandedPrompts, setExpandedPrompts] = useState<Set<string>>(() => new Set());
  const [refreshing, setRefreshing] = useState(false);

  const runAction = async (id: string, fn: () => Promise<unknown>, toastMsg: string) => {
    setBusyIds((prev) => new Set(prev).add(id));
    try {
      await fn();
      await onRefresh();
      showToast({ body: toastMsg, type: "info" });
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : "Action failed",
        type: "error",
      });
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await onRefresh();
    } catch (err) {
      showToast({
        body: err instanceof Error ? err.message : "Couldn't refresh routines",
        type: "error",
      });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div className="jord-scroll-page jord-routines-page">
      <VStack gap={4}>
        <HStack justify="between" align="center" gap={2}>
          <VStack gap={0.5}>
            <Heading level={2}>Routines</Heading>
            <Text type="supporting" color="secondary">
              {routines.filter((r) => r.enabled).length} active of {routines.length} scheduled
            </Text>
          </VStack>
          <Button
            label="Refresh"
            variant="secondary"
            size="sm"
            isLoading={refreshing}
            icon={<RefreshCw size={14} />}
            onClick={handleRefresh}
          />
        </HStack>

        {routines.length === 0 ? (
          <EmptyState
            title="No scheduled routines"
            description="Hermes cron jobs will appear here once configured."
            icon={<Clock size={28} />}
          />
        ) : (
          <VStack gap={3}>
            {routines.map((r) => {
              const isBusy = busyIds.has(r.id);
              const isExpanded = expandedPrompts.has(r.id);
              return (
              <Card key={r.id} padding={4}>
                <VStack gap={3}>
                  <HStack justify="between" align="start" gap={2}>
                    <Text weight="semibold" style={{ flex: 1, minWidth: 0 }}>
                      {r.name}
                    </Text>
                    <Badge
                      label={r.state}
                      variant={r.enabled ? "success" : "neutral"}
                    />
                  </HStack>

                  <MetadataList columns="single">
                    <MetadataListItem label="Schedule" icon={<Clock size={13} />}>
                      {r.schedule}
                    </MetadataListItem>
                  </MetadataList>

                  {r.prompt ? (
                    <button
                      type="button"
                      className="jord-routine-prompt-btn"
                      aria-expanded={isExpanded}
                      onClick={() =>
                        setExpandedPrompts((prev) => {
                          const next = new Set(prev);
                          if (next.has(r.id)) next.delete(r.id);
                          else next.add(r.id);
                          return next;
                        })
                      }
                    >
                      <Text
                        type="supporting"
                        color="secondary"
                        style={
                          isExpanded
                            ? { whiteSpace: "pre-wrap", textAlign: "left" }
                            : {
                                display: "-webkit-box",
                                WebkitLineClamp: 3,
                                WebkitBoxOrient: "vertical",
                                overflow: "hidden",
                                textAlign: "left",
                              }
                        }
                      >
                        {r.prompt}
                      </Text>
                    </button>
                  ) : null}

                  <HStack justify="between" align="center" gap={2}>
                    <Switch
                      label={r.enabled ? "Enabled" : "Paused"}
                      value={r.enabled}
                      isDisabled={isBusy}
                      onChange={(checked) =>
                        runAction(
                          r.id,
                          () => (checked ? api.resumeRoutine(r.id) : api.pauseRoutine(r.id)),
                          checked ? `Resumed ${r.name}` : `Paused ${r.name}`,
                        )
                      }
                    />
                    <Button
                      label="Run now"
                      variant="primary"
                      size="sm"
                      icon={<Play size={13} />}
                      isLoading={isBusy}
                      onClick={() =>
                        runAction(r.id, () => api.runRoutine(r.id), `Triggered ${r.name}`)
                      }
                    />
                  </HStack>
                </VStack>
              </Card>
              );
            })}
          </VStack>
        )}
      </VStack>
    </div>
  );
});
