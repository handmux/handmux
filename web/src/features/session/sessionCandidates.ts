import { getSessions, getSessionTopology } from '../../api.js';

// The display roster is just an ID hint. Confirm misses before treating a
// newly created session as absent. prepareSession verifies the selected name.
export async function sessionCandidates(names: readonly string[]) {
  const sessions = await getSessions();
  if (sessions.some(row => !row.projectOwned && names.includes(row.name))) return sessions;
  return (await getSessionTopology([], { fresh: true })).map(row => row.session);
}
