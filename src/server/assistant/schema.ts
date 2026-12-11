import { DATASET, MODEL } from '../../../data/seed.ts'

export const databaseSchema = `Active physical model: dataset=${DATASET}, model=${MODEL}.
Only label GatherPlan is queryable. Node native properties: id, eventId, dataset, model, kind, payload (JSON STRING), revision (integer).
kind: Event, Department, Activity, Person, Vendor, Task, Resource, Commitment, Message.
Semantic directed edges carry id, eventId, dataset, model, payload (JSON STRING):
Event->CONTAINS->Department; Department->CONTAINS->Activity or Task.
Department->POINT_OF_CONTACT->Person(coordinator).
Person(manager)->REPORTS_TO->Person(coordinator).
Person(manager)->MANAGES->Department or Activity.
Person(manager)->SUPERVISES->Person(volunteer).
Person->PERFORMS->Task; Person->ASSIGNED_TO->Department or Activity.
Vendor->SERVES->Department or Activity; Vendor->PROVIDES->Resource.
Person->COORDINATES_WITH->Vendor; Department->COORDINATES_WITH->Department.
Department->SUPPORTS->Activity; Activity or Task->DEPENDS_ON->Activity or Task (source depends on target).
Activity or Task->REQUIRES->Resource.
Person or Vendor->MADE->Commitment; Commitment->CONCERNS->Activity or Task.
Message->ABOUT->Activity or Task or Vendor or Commitment.
Node payload fields: id, eventId, kind, name, status, description, revision; optional role, personType (coordinator/manager/volunteer/instructor/personnel), services, responsibilities, requirements, availability (unstructured note), availabilitySlots [{startAt,endAt,status:available/unavailable/unknown,note?}], startAt,endAt,dueAt,capacity,unread,receivedAt.
Event payload adds shortName,startDate,endDate,referenceAt,attendeeTarget.
Edge payload fields: id,eventId,source,target,type,label,responsibility?,startAt?,endAt?,dueAt?.
Name, status, personType, schedules and availability are INSIDE serialized payloads, NOT native query properties. Return payloads for backend decoding; never use n.name or n.payload.name or APOC/JSON functions. No speakerIds or separate Manager/Volunteer labels. Contact fields are omitted from inference.
Dates YYYY-MM-DD; times YYYY-MM-DDTHH:mm are event-local, no timezone inference. referenceAt is the planning reference, not wall-clock now.
QUERY GRAMMAR (the backend deliberately accepts a small safe subset of the skill):
One MATCH connected chain, 0..3 fixed typed hops; paths of two or three hops require {id:$someId} on the FIRST node. Each distinct alias must include :GatherPlan or one exact relationship type. Every node and edge is scoped by the backend to dataset/model/eventId. Maps may contain id/kind/revision and the scope keys, using parameters only.
Optional WHERE: alias.nativeProperty (=, <>, <, >, <=, >=, IN, CONTAINS, STARTS WITH, ENDS WITH) $param; IS [NOT] NULL; parentheses, AND, OR.
RETURN [DISTINCT] alias.nativeProperty AS uniqueName [, ...] (max 8 projections); optional ORDER BY returnedName [ASC|DESC]; mandatory LIMIT 1..60.
No literals except LIMIT. No functions, wildcards, repeated aliases, multiple MATCH, OPTIONAL, WITH, subqueries, CALL, UNION, variable lengths, semicolons or comments. Reject unsupported requests rather than expanding the grammar.
Example: MATCH (a:GatherPlan {id:$activityId})<-[r:MANAGES]-(p:GatherPlan) RETURN p.payload AS person, r.payload AS assignment LIMIT 60
For named entities use supplied directory IDs. For records absent from the directory retrieve a bounded kind or use payload CONTAINS $needle as a candidate search, then verify decoded names. Never infer a precise name match from a JSON substring alone.
Generate up to four complementary queries together. Return node and edge payloads needed to establish relationships. Counts may be capped; a full LIMIT does not prove completeness.
Deterministic analysis requests: retrieve relevant activity/person/vendor/assignment payloads for grounding. The backend separately computes complete timing, conflicts, availability and hypothetical impact from a bounded event graph with visible retrieval traces. Never infer available from missing periods. Missing qualifications or ownership does not imply eligibility. No writes or external actions.`
