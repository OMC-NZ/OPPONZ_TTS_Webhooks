const express = require("express");
const hmacVerify = require("../../../middleware/hmacVerify");
const { sendMail } = require("../../../utils/sendMail");
const { processPaidOrder } = require("../paid/shopifyshop-paid");
const { shopDomain, getOrderId, recordRisk, submitIfLow } = require("../../../ceva/ttsOrderRisk");

const router = express.Router();
const topic = "orders/risk_assessment_changed";
const deliveries = new Map();
const deduplicationMs = 24 * 60 * 60 * 1000;

router.post(
    "/",
    express.raw({ type: "application/json", limit: process.env.WEBHOOK_RAW_LIMIT || "5mb" }),
    hmacVerify({ secret: process.env.TTS_RISK_WEBHOOK_SECRET || process.env.TTS_WEBHOOK_SECRET }),
    async (req, res) => {
        const webhookId = req.get("X-Shopify-Webhook-Id");
        const receivedTopic = req.get("X-Shopify-Topic");
        const receivedShop = req.get("X-Shopify-Shop-Domain");
        if (receivedTopic !== topic || receivedShop !== shopDomain) {
            console.warn("[TTS Shopify] Risk webhook rejected", { webhookId, receivedTopic, receivedShop });
            return res.status(400).send("Unexpected Shopify topic or shop");
        }

        let assessment;
        try {
            assessment = JSON.parse(req.body.toString("utf8"));
        } catch {
            console.warn("[TTS Shopify] Risk webhook has invalid JSON", { webhookId });
            return res.status(400).send("Invalid JSON");
        }

        const riskLevel = assessment?.risk_level?.toLowerCase?.();
        const isShopifyAssessment = assessment?.provider_id === null;
        if (!isShopifyAssessment || !["low", "medium", "high"].includes(riskLevel)) {
            console.log("[TTS Shopify] Risk notification skipped", { webhookId, riskLevel, isShopifyAssessment });
            return res.sendStatus(204);
        }

        const orderId = getOrderId(assessment.admin_graphql_api_order_id, assessment.order_id);
        if (!orderId) {
            console.warn("[TTS Shopify] Risk webhook missing order ID", { webhookId, riskLevel });
            return res.status(400).send("Missing Shopify order ID");
        }

        recordRisk(orderId, riskLevel);
        if (riskLevel === "low") {
            void submitIfLow(orderId, processPaidOrder).catch((err) => {
                console.error("[TTS Shopify] Could not process paid order", { orderId, message: err.message });
            });
            return res.sendStatus(204);
        }

        let delivery = webhookId && deliveries.get(webhookId);
        if (!delivery) {
            const level = riskLevel.toUpperCase();
            delivery = sendMail({
                to: process.env.DEVE_EMAIL,
                subject: `[TTS Shopify] ${level} fraud risk for order ${orderId}`,
                text: `Shopify 识别到 Order ${orderId} 可能存在风险，请核对无误后，再执行后续操作。`,
                key: "ONLINEKONEC"
            });
            if (webhookId) deliveries.set(webhookId, delivery);
            delivery.then(
                () => {
                    console.log("[TTS Shopify] Risk notification accepted by SMTP", { webhookId, orderId, riskLevel });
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
            console.error("[TTS Shopify] Risk notification failed", { webhookId, orderId, message: err.message });
            return res.sendStatus(503);
        }
    }
);

module.exports = router;
