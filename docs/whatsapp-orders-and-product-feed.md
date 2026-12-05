# Product feed and WhatsApp orders

- The public `/feeds/meta-products.csv` URL always exports current published products.
- Each product's `link` opens WhatsApp with a `WFORM_ORDER:<product-id>` reference.
- The WhatsApp webhook records matching product requests in `whatsapp_orders`.
- Administrators can review and update order status from the WhatsApp orders page.
- WhatsApp form registrations can be paused independently of product enquiries and order requests.
- Product photos are uploaded from the admin device to the private R2 bucket and delivered through the Worker image route.
