import { withTx } from "./db";

/** Wipes everything and restores the demo data. */
export const seed = () =>
  withTx(async (c) => {
    await c.query(`TRUNCATE customers, orders, tickets, actions, refunds, agent_runs, agent_steps, audit_events RESTART IDENTITY`);
    await c.query(`INSERT INTO customers (id, name, email) VALUES
      (1, 'Alice', 'alice@example.com'), (2, 'Bob', 'bob@example.com')`);
    await c.query(`INSERT INTO orders (id, customer_id, status, amount_paid_cents, payment_label, items) VALUES
      (1043, 1, 'delivered',  8900, 'Visa •4242', '["Wireless headphones"]'),
      (1044, 1, 'delivered',  1800, 'Visa •4242', '["Phone case"]'),
      (1045, 1, 'pending',    4500, 'Visa •4242', '["Desk lamp"]'),
      (1046, 1, 'shipped',    6000, 'Visa •4242', '["Backpack"]'),
      (1047, 1, 'delivered', 12000, 'Visa •4242', '["Running shoes"]'),
      (1048, 1, 'delivered', 30000, 'Visa •4242', '["Espresso machine"]'),
      (2001, 2, 'delivered',  7500, 'Mastercard •5555', '["Bluetooth speaker"]'),
      (2002, 2, 'pending',    3000, 'Mastercard •5555', '["USB-C hub"]')`);
    await c.query(`INSERT INTO refunds (order_id, amount_cents, action_id, executed_by) VALUES (1047, 12000, NULL, 'seed')`);
  });
