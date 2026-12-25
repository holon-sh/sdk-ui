import { connect } from "holon-ui/runtime";
import "./styles.css";

const { app } = await connect({ identity: { name: "example.com/checkout", version: "1" }, contract: null, own: "checkout", endpoint: "/mcp/checkout" });
const { format } = await import("./format.js");
document.querySelector("#total").innerHTML = format((await app.tools.get_order({ orderId: "1" })).total);
