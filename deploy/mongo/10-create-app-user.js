const databaseName = process.env.MONGODB_DATABASE;
const username = process.env.MONGO_APP_USERNAME;
const password = process.env.MONGO_APP_PASSWORD;

if (!databaseName || !username || !password) {
    throw new Error("MongoDB application user settings are required");
}

db.getSiblingDB(databaseName).createUser({
    user: username,
    pwd: password,
    roles: [{ role: "readWrite", db: databaseName }],
});
