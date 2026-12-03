const PAGE_SIZE = 50;
const sameEmail = (actual, expected) => typeof actual === 'string' && actual.toLowerCase() === expected.toLowerCase();

function checkFixtureIdentity(user, { email }, expectedId) {
    if (!user?.id || (expectedId && user.id !== expectedId) || !sameEmail(user.email, email)
        || user.is_anonymous === true || user.app_metadata?.provider !== 'email') {
        throw new Error('Refusing to change an account that does not match the expected local audit identity.');
    }
    return user;
}

// Auth lists one page at a time. Confirm the specific account immediately
// before the caller resets its test password. Display names are editable.
export async function findLocalAuditAuthUser(auth, fixture) {
    let page = 1;
    const seenPageEnds = new Set();
    for (;;) {
        const { data, error } = await auth.listUsers({ page, perPage: PAGE_SIZE });
        if (error) throw error;
        if (!Array.isArray(data?.users)) throw new Error('Local Auth did not return an account list.');
        const matches = data.users.filter(user => sameEmail(user.email, fixture.email));
        if (matches.length > 1) throw new Error('Local Auth returned an ambiguous audit identity.');
        if (matches.length) {
            const candidate = checkFixtureIdentity(matches[0], fixture);
            const pinned = await auth.getUserById(candidate.id);
            if (pinned.error) throw pinned.error;
            return checkFixtureIdentity(pinned.data?.user, fixture, candidate.id);
        }
        // Some local Auth versions omit Link. For an exactly full last page
        // one harmless empty read establishes that the email really is absent.
        if (data.nextPage == null && data.users.length < PAGE_SIZE) return null;
        const next = data.nextPage ?? page + 1;
        const end = data.users.at(-1)?.id;
        if (next !== page + 1 || !end || seenPageEnds.has(end)) {
            throw new Error('Local Auth pagination did not advance reliably.');
        }
        seenPageEnds.add(end);
        page = next;
    }
}

export { checkFixtureIdentity as checkLocalAuditAuthUser };
