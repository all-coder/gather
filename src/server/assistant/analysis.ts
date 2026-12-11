import { isDone, type PlanNode, type Relationship } from '../../shared/schema.ts'
import type { queryPlanSchema } from './types.ts'
import type { z } from 'zod'

type Interval = { startAt: string; endAt: string }
interface Assignment { edge: Relationship; person: PlanNode; target: PlanNode; interval: Interval | null }
const assignmentTypes = new Set(['MANAGES', 'ASSIGNED_TO', 'PERFORMS', 'SERVES'])
export function period(node: PlanNode, edge?: Relationship): Interval | null {
  if (edge && (edge.startAt || edge.endAt || edge.dueAt)) return edge.startAt && edge.endAt && edge.endAt > edge.startAt ? { startAt: edge.startAt, endAt: edge.endAt } : null
  const startAt = node.startAt
  const endAt = node.endAt
  return startAt && endAt && endAt > startAt ? { startAt, endAt } : null
}
export function overlaps(a: Interval, b: Interval): boolean { return a.startAt < b.endAt && b.startAt < a.endAt }
function contains(a: Interval, b: Interval): boolean { return a.startAt <= b.startAt && a.endAt >= b.endAt }
export function availability(node: PlanNode, slot: Interval | null): 'available' | 'unavailable' | 'unknown' {
  if (!slot) return 'unknown'
  const slots = [...(node.availabilitySlots ?? [])].sort((a, b) => a.startAt.localeCompare(b.startAt))
  if (slots.some((item) => item.status === 'unavailable' && overlaps(item, slot))) return 'unavailable'
  if (slots.some((item) => item.status === 'unknown' && overlaps(item, slot))) return 'unknown'
  let coveredUntil = slot.startAt
  for (const block of slots) if (block.status === 'available' && block.startAt <= coveredUntil && block.endAt > coveredUntil) coveredUntil = block.endAt
  return coveredUntil >= slot.endAt ? 'available' : 'unknown'
}

export function analyzeEvent(nodes: PlanNode[], edges: Relationship[], complete: boolean, request: z.infer<typeof queryPlanSchema>['analysis'], selectedId: string | null) {
  if (!complete) return { complete: false as const, limitation: 'Event exceeds the analysis cap (300 entities / 1200 relationships). No complete conflict, impact or availability conclusion can be drawn.' }
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const unavailable = new Set(request.mode === 'hypothetical' ? request.unavailableIds : [])
  if ([...unavailable].some((id) => !['Person', 'Vendor'].includes(byId.get(id)?.kind ?? ''))) return { complete: false as const, limitation: 'The hypothetical subject was not a recorded person or vendor. Ask which recorded entity is unavailable.' }
  if (request.mode === 'hypothetical' && !unavailable.size) return { complete: false as const, limitation: 'No recorded unavailable subject was identified. Ask for clarification.' }
  const ref = (node: PlanNode) => ({ id: node.id, name: node.name, kind: node.kind, personType: node.personType })
  if (edges.some((edge) => !byId.has(edge.source) || !byId.has(edge.target))) return { complete: false as const, limitation: 'Some relationship endpoints were missing from the event directory; analysis cannot establish complete coverage.' }
  const assignments: Assignment[] = edges.flatMap((edge) => {
    const person = byId.get(edge.source), target = byId.get(edge.target)
    return assignmentTypes.has(edge.type) && person && ['Person', 'Vendor'].includes(person.kind) && target && ['Department', 'Activity', 'Task'].includes(target.kind) && !isDone(target)
      ? [{ edge, person, target, interval: period(target, edge) }] : []
  })
  const conflicts = assignments.flatMap((first, index) => assignments.slice(index + 1).flatMap((second) =>
    first.person.id === second.person.id && first.target.id !== second.target.id && first.interval && second.interval && overlaps(first.interval, second.interval)
      ? [{ entity: ref(first.person), first: { target: ref(first.target), ...first.interval, relationshipId: first.edge.id }, second: { target: ref(second.target), ...second.interval, relationshipId: second.edge.id }, overlap: { startAt: first.interval.startAt > second.interval.startAt ? first.interval.startAt : second.interval.startAt, endAt: first.interval.endAt < second.interval.endAt ? first.interval.endAt : second.interval.endAt } }] : []))
  const impacts = new Map<string, { entity: ReturnType<typeof ref>; causes: { relationshipId: string; type: string; source: ReturnType<typeof ref>; target: ReturnType<typeof ref>; reason: string }[] }>()
  const addImpact = (id: string, edge: Relationship, reason: string): void => {
    const node = byId.get(id)
    if (!node || isDone(node)) return
    const existing = impacts.get(id) ?? { entity: ref(node), causes: [] }
    if (!existing.causes.some((cause) => cause.relationshipId === edge.id && cause.reason === reason)) existing.causes.push({ relationshipId: edge.id, type: edge.type, source: ref(byId.get(edge.source)!), target: ref(byId.get(edge.target)!), reason })
    impacts.set(id, existing)
  }
  for (const edge of edges) {
    if (unavailable.has(edge.source) && ['MANAGES', 'ASSIGNED_TO', 'PERFORMS', 'SERVES', 'PROVIDES', 'SUPERVISES', 'REPORTS_TO', 'COORDINATES_WITH', 'MADE'].includes(edge.type)) addImpact(edge.target, edge, edge.type === 'SUPERVISES' ? 'Supervisor assumed unavailable; volunteer assignments remain recorded' : 'Recorded responsibility belongs to the assumed unavailable entity')
    if (unavailable.has(edge.target) && ['POINT_OF_CONTACT', 'REPORTS_TO'].includes(edge.type)) addImpact(edge.source, edge, 'Recorded contact or reporting continuity may be affected; assignments remain recorded')
  }
  for (let iteration = 0; iteration < nodes.length; iteration++) {
    const before = impacts.size
    for (const edge of edges) {
      if (impacts.has(edge.source) && ['CONTAINS', 'SUPPORTS', 'CONCERNS'].includes(edge.type)) addImpact(edge.target, edge, 'Possible downstream impact through a recorded relationship; cancellation is not established')
      if (impacts.has(edge.source) && byId.get(edge.source)?.kind === 'Person' && ['MANAGES', 'ASSIGNED_TO', 'PERFORMS'].includes(edge.type)) addImpact(edge.target, edge, 'Possible oversight continuity impact; this person and their recorded assignment are not assumed unavailable')
      if (impacts.has(edge.target) && ['DEPENDS_ON', 'REQUIRES'].includes(edge.type)) addImpact(edge.source, edge, 'Recorded dependency may be affected; failure is not established')
    }
    if (impacts.size === before) break
  }
  const affected = new Set([...impacts.keys()].filter((id) => ['Activity', 'Task'].includes(byId.get(id)?.kind ?? '')))
  const focusIds = request.focusIds.length ? request.focusIds : selectedId ? [selectedId] : []
  if (focusIds.some((id) => !byId.has(id))) return { complete: false as const, limitation: 'An analysis focus was not a recorded event entity. Ask for clarification.' }
  for (const id of focusIds) {
    const focus = byId.get(id)
    if (focus && ['Activity', 'Task'].includes(focus.kind)) affected.add(id)
    if (request.mode === 'schedule') {
      for (const assignment of assignments) if (assignment.person.id === id || focus?.kind === 'Event') affected.add(assignment.target.id)
      if (focus?.kind === 'Department') for (const edge of edges) if (edge.source === id && ['CONTAINS', 'SUPPORTS'].includes(edge.type)) affected.add(edge.target)
    }
  }
  if (!focusIds.length && request.mode === 'schedule') for (const assignment of assignments) affected.add(assignment.target.id)
  const coverage = assignments.filter((assignment) => unavailable.has(assignment.person.id) && assignment.target.kind !== 'Department').map((lost) => {
    const remaining = assignments.filter((other) => other.target.id === lost.target.id && other.edge.type === lost.edge.type && other.person.personType === lost.person.personType && !unavailable.has(other.person.id))
    return {
      target: ref(lost.target), lostEntity: ref(lost.person), relationshipId: lost.edge.id, assignmentType: lost.edge.type, slot: lost.interval,
      otherRecordedAssignmentsInSlot: remaining.filter((other) => lost.interval && other.interval && contains(other.interval, lost.interval)).map((other) => ({ ...ref(other.person), availability: availability(other.person, lost.interval) })),
      unknownTimingAssignments: remaining.filter((other) => !other.interval).map((other) => ref(other.person)),
      interpretation: 'Other assignments do not establish coverage of the lost duties. Staffing requirements, qualifications and replacement responsibility are unknown.'
    }
  })
  let candidateSlotsLimited = false
  const candidates = (request.includeCandidates ? [...affected].slice(0, 20) : []).flatMap((id) => {
    const target = byId.get(id)
    if (!target || !['Activity', 'Task'].includes(target.kind) || isDone(target)) return []
    const lostSlots = assignments.filter((assignment) => assignment.target.id === id && unavailable.has(assignment.person.id)).map((assignment) => assignment.interval)
    const slots = lostSlots.length ? lostSlots : [period(target)]
    const unique = [...new Map(slots.map((slot) => [slot ? `${slot.startAt}/${slot.endAt}` : 'unknown', slot])).values()]
    if (unique.length > 3) candidateSlotsLimited = true
    return unique.slice(0, 3).map((slot) => ({
      target: ref(target), slot,
      people: nodes.filter((node) => node.kind === 'Person' && !unavailable.has(node.id) && !isDone(node) && (!assignments.some((assignment) => assignment.target.id === id && unavailable.has(assignment.person.id) && assignment.person.personType === 'manager') || node.personType === 'manager')).map((node) => {
        const recorded = assignments.filter((item) => item.person.id === node.id)
        const busy = recorded.filter((item) => item.target.id !== id && slot && item.interval && overlaps(slot, item.interval))
        const unknownOtherAssignment = recorded.some((item) => item.target.id !== id && !item.interval)
        const available = availability(node, slot)
        const recordedOnTarget = recorded.some((item) => item.target.id === id)
        return { id: node.id, name: node.name, role: node.role, personType: node.personType, availability: available,
          busyTargetIds: [...new Set(busy.map((item) => item.target.id))], busyTargets: [...new Map(busy.map((item) => [item.target.id, ref(item.target)] as const)).values()], unknownOtherAssignment,
          timingCandidate: available === 'available' && !busy.length && !unknownOtherAssignment && !recordedOnTarget, recordedOnTarget }
      })
    }))
  })
  const outstandingCommitments = nodes.filter((node) => node.kind === 'Commitment' && !isDone(node)).map((node) => ({ ...ref(node), status: node.status, dueAt: node.dueAt,
    relationships: edges.filter((edge) => edge.source === node.id || edge.target === node.id).map(({ id, source, target, type }) => ({ id, source, target, type })) }))
  return {
    complete: true as const, hypothetical: request.mode === 'hypothetical', assumedUnavailable: [...unavailable].map((id) => ref(byId.get(id)!)),
    subjects: [...new Set([...unavailable, ...focusIds])].map((id) => byId.get(id)),
    directResponsibilities: edges.filter((edge) => unavailable.has(edge.source) && ['MANAGES', 'ASSIGNED_TO', 'PERFORMS', 'SERVES', 'PROVIDES', 'SUPERVISES', 'COORDINATES_WITH', 'MADE'].includes(edge.type)).map((edge) => ({ relationshipId: edge.id, type: edge.type, source: ref(byId.get(edge.source)!), target: ref(byId.get(edge.target)!), label: edge.label, responsibility: edge.responsibility, interval: period(byId.get(edge.target)!, edge) })),
    reportingLines: edges.filter((edge) => edge.type === 'REPORTS_TO' && (unavailable.has(edge.source) || unavailable.has(edge.target))).map((edge) => ({ manager: ref(byId.get(edge.source)!), reportsToCoordinator: ref(byId.get(edge.target)!) })),
    affectedPersonnel: nodes.filter((node) => node.kind === 'Person' && !unavailable.has(node.id)).flatMap((node) => {
      const recorded = assignments.filter((item) => item.person.id === node.id && affected.has(item.target.id))
      return recorded.length ? [{ person: ref(node), assignments: recorded.map((item) => ({ type: item.edge.type, target: ref(item.target), interval: item.interval })), interpretation: 'Assignments remain recorded; possible continuity impact does not make this person unavailable.' }] : []
    }),
    sharedDepartmentAssignments: nodes.filter((node) => node.kind === 'Person').flatMap((node) => {
      const departments = assignments.filter((item) => item.person.id === node.id && item.target.kind === 'Department').map((item) => ref(item.target))
      return departments.length > 1 ? [{ person: ref(node), departments }] : []
    }),
    impacts: [...impacts.values()], coverage, candidates, candidatesLimited: candidateSlotsLimited || (request.includeCandidates && affected.size > 20),
    conflicts: conflicts.slice(0, 80), conflictsLimited: conflicts.length > 80,
    untimedAssignments: assignments.filter((item) => !item.interval).map((item) => item.edge.id), outstandingCommitments,
    rules: 'Intervals are half-open event-local [start,end). Adjacent assignments do not conflict. Explicit assignment periods override target schedules; a deadline or partial interval is not an occupied time range. Untimed department duties and assignments leave conflict-free availability unknown. Overlaps are potential conflicts, not proof of exclusivity or capacity. Department duties and lost supervision do not cancel assignments. Manager timing candidates must have personType manager; role alone does not prove qualifications. All hypothetical impacts are possibilities, not database changes.'
  }
}
