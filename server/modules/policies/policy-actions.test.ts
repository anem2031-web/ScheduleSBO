import { describe, expect, it, vi, afterEach } from "vitest";
import { sendPolicyWhatsApp } from "./policy-actions";

afterEach(()=>vi.unstubAllEnvs());
function configured(){vi.stubEnv("WHATSAPP_POLICY_PHONE_NUMBER_ID","10001");vi.stubEnv("WHATSAPP_POLICY_ACCESS_TOKEN","test-only");vi.stubEnv("WHATSAPP_POLICY_TEMPLATE_NAME","work_policy_notice");vi.stubEnv("WHATSAPP_POLICY_TEMPLATE_APPROVED","true");}
describe("policy notification delivery",()=>{
  it("does not call WhatsApp when its approved template is unavailable",async()=>{
    vi.stubEnv("WHATSAPP_POLICY_TEMPLATE_APPROVED","false");const send=vi.fn();
    expect((await sendPolicyWhatsApp("966530212976","Supervisor","Notice",send)).state).toBe("pending");expect(send).not.toHaveBeenCalled();
  });
  it("a placeholder phone number is a review issue, never a delivery",async()=>{
    configured();const send=vi.fn();expect((await sendPolicyWhatsApp("123456789","Supervisor","Notice",send)).state).toBe("needs_review");expect(send).not.toHaveBeenCalled();
  });
  it("requires the provider's message id before marking delivery accepted",async()=>{
    configured();const send=vi.fn().mockResolvedValue(new Response(JSON.stringify({messages:[{id:"wamid.test"}]}),{status:200}));
    const result=await sendPolicyWhatsApp("966530212976","Supervisor","Shift cancelled",send);
    expect(result).toMatchObject({state:"completed",messageId:"wamid.test"});
    const body=JSON.parse(send.mock.calls[0][1].body);expect(body.template.components[0].parameters).toEqual([{type:"text",text:"Supervisor"},{type:"text",text:"Shift cancelled"}]);
  });
  it("does not silently retry an uncertain request or claim confirmed delivery",async()=>{
    configured();const send=vi.fn().mockRejectedValue(new Error("network timeout"));
    expect(await sendPolicyWhatsApp("966530212976","Supervisor","Notice",send)).toMatchObject({state:"needs_review",error:expect.stringContaining("UNKNOWN")});expect(send).toHaveBeenCalledTimes(1);
  });
  it("an accepted response without a traceable id needs human review",async()=>{
    configured();const send=vi.fn().mockResolvedValue(new Response("{}",{status:200}));
    expect((await sendPolicyWhatsApp("966530212976","Supervisor","Notice",send)).state).toBe("needs_review");
  });
});
