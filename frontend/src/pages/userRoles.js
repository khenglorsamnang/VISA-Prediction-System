export const USER_ROLES = Object.freeze(["ADMIN", "STAFF"]);

export function normalizeUserRole(value) {
  const role = String(value ?? "").trim().toUpperCase();
  return USER_ROLES.includes(role) ? role : "";
}

export function countUserRoles(users) {
  return users.reduce(
    (counts, user) => {
      const role = normalizeUserRole(user.role);
      if (role) counts[role] += 1;
      return counts;
    },
    { ADMIN: 0, STAFF: 0 },
  );
}
