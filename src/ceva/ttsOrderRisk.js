const fs = require("node:fs");
const path = require("node:path");

const stateDir = path.resolve(__dirname, "../../data/tts-order-risk");
const shopDomain = "thetechnologystorenz.myshopify.com";
const blockedLevels = new Set(["medium", "high"]);

function getOrderId(gid, id) {
    return /^gid:\/\/shopify\/Order\/(\d+)$/.exec(gid)?.[1] ||
        (Number.isSafeInteger(id) && id > 0 ? String(id) : undefined) ||
        (typeof id === "string" && /^\d+$/.test(id) ? id : undefined);
}

function read(orderId) {
    try {
        return JSON.parse(fs.readFileSync(path.join(stateDir, orderId + ".json"), "utf8"));
    } catch (err) {
        if (err.code !== "ENOENT") throw err;
        return {};
    }
}

function write(orderId, state) {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const file = path.join(stateDir, orderId + ".json");
    const temp = file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
    fs.renameSync(temp, file);
}

function recordRisk(orderId, level) {
    const state = read(orderId);
    if (!blockedLevels.has(state.risk) || blockedLevels.has(level)) state.risk = level;
    if (blockedLevels.has(state.risk) && state.pending) {
        state.status = "blocked";
        delete state.pending;
    }
    write(orderId, state);
    return state.status;
}

function recordPaid(orderId, shop, order) {
    const state = read(orderId);
    if (state.status) return;
    if (blockedLevels.has(state.risk)) {
        state.status = "blocked";
    } else {
        state.pending = { shop, order };
    }
    write(orderId, state);
}

const active = new Set();

async function submitIfLow(orderId, processOrder) {
    const state = read(orderId);
    if (!state.pending || state.risk !== "low" || active.has(orderId)) return;

    active.add(orderId);
    try {
        const result = await processOrder(state.pending.shop, state.pending.order, {
            beforeSubmit() {
                const latest = read(orderId);
                if (latest.risk !== "low") return false;
                latest.status = "submitting";
                delete latest.pending;
                write(orderId, latest);
                return true;
            },
            afterSubmit() {
                const latest = read(orderId);
                latest.status = "submitted";
                write(orderId, latest);
            }
        });
        if (result?.skipped) {
            const latest = read(orderId);
            if (latest.pending) {
                latest.status = "not_required";
                delete latest.pending;
                write(orderId, latest);
            }
        }
    } finally {
        active.delete(orderId);
    }
}

module.exports = { shopDomain, getOrderId, recordRisk, recordPaid, submitIfLow };
