const express = require("express");
const hmacVerify = require("../../../middleware/hmacVerify");
const { sendMail } = require("../../../utils/sendMail");

const router = express.Router();
const shopDomain = "thetechnologystorenz.myshopify.com";
const topic = "orders/risk_assessment_changed";
const deliveries = new Map();
const deduplicationMs = 24 * 60 * 60 * 1000;

router.post(
    "/",
    express.raw({ type: "application/json", limit: process.env.WEBHOOK_RAW_LIMIT || "5mb" }),
    hmacVerify({ secret: process.env.TTS_RISK_WEBHOOK_SECRET || process.env.TTS_WEBHOOK_SECRET }),
    async (req, res) => {
        if (req.get("X-Shopify-Topic") !== topic ||
            req.get("X-Shopify-Shop-Domain") !== shopDomain) {
            return res.status(400).send("Unexpected Shopify topic or shop");
        }

        let assessment;
        try {
            assessment = JSON.parse(req.body.toString("utf8"));
        } catch {
            return res.status(400).send("Invalid JSON");
        }

        const riskLevel = assessment?.risk_level?.toLowerCase?.();
        if (assessment?.provider_id !== null || !["medium", "high"].includes(riskLevel)) {
            return res.sendStatus(204);
        }

        const gid = assessment.admin_graphql_api_order_id;
        const rawId = assessment.order_id;
        const orderId = /^gid:\/\/shopify\/Order\/(\d+)$/.exec(gid)?.[1] ||
            (Number.isSafeInteger(rawId) && rawId > 0 ? String(rawId) : undefined) ||
            (typeof rawId === "string" && /^\d+$/.test(rawId) ? rawId : undefined);
        if (!orderId) return res.status(400).send("Missing Shopify order ID");

        const webhookId = req.get("X-Shopify-Webhook-Id");
        let delivery = webhookId && deliveries.get(webhookId);
        if (!delivery) {
            const level = riskLevel.toUpperCase();
            delivery = sendMail({
                to: process.env.DEVE_EMAIL,
                subject: `[TTS Shopify] ${level} fraud risk for order ${orderId}`,
                text: `Shopify assessed this order as ${riskLevel} risk for fraudulent chargeback.\n\nReview the order in Shopify: https://${shopDomain}/admin/orders/${orderId}`,
                key: "ONLINEKONEC"
            });
            if (webhookId) deliveries.set(webhookId, delivery);
            delivery.then(
                () => {
                    if (webhookId) {
                        setTimeout(() => deliveries.delete(webhookId), deduplicationMs).unref();
                    }
                },
                () => {
                    if (webhookId) deliveries.delete(webhookId);
                }
            );
        }

        try {
            await delivery;
            return res.sendStatus(204);
        } catch (err) {
            console.error("[TTS Shopify] Risk notification failed", { orderId, message: err.message });
            return res.sendStatus(503);
        }
    }
);

module.exports = router;
