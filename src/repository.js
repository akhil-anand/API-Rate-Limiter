const publicFields = { id: true, name: true, policyName: true, revoked: true };
const paging = ({ limit, offset }) => ({
  take: limit,
  skip: offset,
  orderBy: { name: "asc" },
});
export class Repository {
  constructor(db) {
    this.db = db;
  }
  save({ name, ...settings }) {
    return this.db.$transaction(async (tx) => {
      // Serialize edits to a policy. Identical PUT retries keep the existing counter version.
      await tx.policy.createMany({
        data: [{ name, ...settings }],
        skipDuplicates: true,
      });
      const [row] =
        await tx.$queryRaw`SELECT * FROM "Policy" WHERE name=${name} FOR UPDATE`;
      if (Object.entries(settings).every(([k, v]) => row[k] === v)) return row;
      return tx.policy.update({
        where: { name },
        data: { ...settings, version: { increment: 1 } },
      });
    });
  }
  policies(query) {
    return this.db.policy.findMany(paging(query));
  }
  clients(query) {
    return this.db.client.findMany({ ...paging(query), select: publicFields });
  }
  create(data) {
    return this.db.client.create({ data, select: publicFields });
  }
  revoke(id) {
    return this.db.client.update({
      where: { id },
      data: { revoked: true },
      select: publicFields,
    });
  }
  lookup(digest) {
    return this.db.client.findUnique({
      where: { digest },
      select: { id: true, revoked: true, policy: true },
    });
  }
}
