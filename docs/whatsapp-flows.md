# WhatsApp Flows in W-Form

W-Form can create and manage a Meta WhatsApp Flow for collecting product order requests inside WhatsApp.

## What the order Flow collects

1. Product selection from published, in-stock W-Form products.
2. Quantity, customer name, size and colour preference.
3. Delivery town, full address or landmark, and additional instructions.
4. A final submission to the WhatsApp webhook.

A completed Flow response is stored in `wa_flow_submissions`. If the selected product is still published, W-Form also creates a record in `whatsapp_orders`, so it appears in WhatsApp Orders.

## Meta setup

- The WhatsApp Business Account must be verified and maintain a high messaging quality rating to publish and send Flows.
- The connected system-user token needs WhatsApp Business management and messaging permissions.
- The Meta app webhook must remain subscribed to the `messages` field. W-Form verifies incoming webhook signatures using `META_APP_SECRET`.
- Create the order Flow from **W-Form Admin → WhatsApp Flows → Create order Flow**.
- Review the draft in WhatsApp Manager if Meta reports validation issues, then publish it from W-Form or WhatsApp Manager.

Meta controls Flow validation and publication. W-Form surfaces any validation errors returned during the Flow JSON upload. Creating a Flow draft in W-Form does not bypass Meta's review or account eligibility checks.

## Sending

The W-Form sender sends an interactive Flow message using the current Flow JSON 7.3 format. This is a customer-service message and can be sent inside the 24-hour customer-service window after the customer last messaged the business. To start a conversation outside that window, use an approved message template with a Flow button.

## Order handling

Flow submissions are order requests, not payments or confirmed orders. W-Form does not collect card details or take payment in the Flow. The business team must confirm product availability, delivery cost, payment method and final order acceptance with the customer.

Product choices are supplied from the current published, in-stock W-Form catalogue when the Flow is sent. If the selected product is no longer available when the response arrives, the response is still stored for review, but W-Form does not create a product order record for that unavailable product.
