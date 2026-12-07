require("dotenv").config();
const getCEVAToken = require("./Token");
const { postJSONToCEVA } = require("../utils/postJSONToCEVA");

function toLocalISOStringWithoutTZ(dateStr) {
    const d = new Date(dateStr);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const hours = String(d.getHours()).padStart(2, "0");
    const minutes = String(d.getMinutes()).padStart(2, "0");
    const seconds = String(d.getSeconds()).padStart(2, "0");
    return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;
}

function normalizeLineDetails(input) {
    const arr = Array.isArray(input) ? input : [input];
    return arr.reduce((acc, item) => {
        const title = (item.title ?? "").toString();
        // 如果 title 含 OPPO，就跳过（不 push）
        if (title.toUpperCase().includes("OPPO") || title.toUpperCase().includes("ULTIMATE")) {
            return acc;
        }

        // 否则 push 转换后的对象
        acc.push({
            productType: "C",
            branch: "4002",
            productCode: String(item.sku).toUpperCase() ?? "",
            requestedQuantity: item.quantity ?? 0,
        });

        return acc;
    }, []);
}

function trimToMax(value, maxLength) {
    return String(value ?? "").trim().slice(0, maxLength);
}

async function createOrder(shopShort, body, { beforeSubmit, afterSubmit } = {}) {
    const url = process.env.CEVA_ORDER_URL;
    const lineDetails = normalizeLineDetails(body.line_items);
    const shippingAddress = body.shipping_address || {};
    // 如果过滤后没东西，直接返回，不去调 CEVA
    if (lineDetails.length === 0) {
        console.log(`${shopShort.name} ${body.name}没有可供CEVA发货的商品`);
        return { skipped: true, message: `${shopShort.name} ${body.name} has no items available for CEVA to ship` };
    }

    const payload = {
        "senderId": "OPPONZ",
        "orderID": shopShort.name + body.name,
        "action": "create",
        "tpid": "BPNZJDE",
        "tpid_version": "ORCH001",
        "billTo": shopShort.billTo,
        "shipTo": shopShort.shipTo,
        "requestedDate": toLocalISOStringWithoutTZ(body.created_at),
        "poRecyclingPeriodInMonths": 99999,
        "shippingAddress": {
            "organisation": shippingAddress.company ?? "",
            "recipient": shippingAddress.name,
            "deliveryAddress": trimToMax(shippingAddress.address1, 40),
            "suburb": shippingAddress.address2,
            "city": shippingAddress.province,
            "countryCode": "NZ",
            "postCode": shippingAddress.zip,
            "mobileNumber": shippingAddress.phone ?? "",
        },
        "lineDetails": lineDetails,
    };

    // const payload = {
    //     "senderId": "OPPONZ",
    //     "orderID": "TTS9993",
    //     "action": "create",
    //     "tpid": "BPNZJDE",
    //     "tpid_version": "ORCH001",
    //     "billTo": "2086822",
    //     "shipTo": "2086823",
    //     "requestedDate": toLocalISOStringWithoutTZ(body.created_at),
    //     "poRecyclingPeriodInMonths": 99999,
    //     "shippingAddress": {
    //         "organisation": body.shipping_address.company ?? "",
    //         "recipient": body.shipping_address.name,
    //         "deliveryAddress": body.shipping_address.address1,
    //         "suburb": body.shipping_address.address2,
    //         "city": body.shipping_address.province,
    //         "countryCode": "NZ",
    //         "postCode": body.shipping_address.zip,
    //         "mobileNumber": body.shipping_address.phone ?? "",
    //     },
    //     "lineDetails": [
    //         {
    //             "productType": "C",
    //             "branch": "4002",
    //             "productCode": "WHILL MODEL C BLACK",
    //             "requestedQuantity": 1,
    //         },
    //         {
    //             "productType": "C",
    //             "branch": "4002",
    //             "productCode": "D183S",
    //             "requestedQuantity": 1,
    //         }
    //     ]
    // }

    const token = await getCEVAToken();
    if (beforeSubmit && !beforeSubmit()) return { skipped: true };

    const res = await postJSONToCEVA(
        url,
        payload,
        { Authorization: `Bearer ${token}` }, // headers
        { timeoutMs: 15000, retries: beforeSubmit ? 0 : 2, baseDelayMs: 500 }
    );

    afterSubmit?.();
    const data = await res.json();

    return {
        ...data,
        sentLineDetails: lineDetails
    };
}

module.exports = createOrder;
