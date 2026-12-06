import { chat, conv, got, list, show } from "./mount";
import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useC2 } from "../../src/store";
import { Chat } from "../../src/components/Chat";

test("question answers only mark options in their own question and preserve commas", async () => {
  await list(conv("cards")); useC2.getState().open("cards"); await show(<Chat/>);
  const q = (question: string, labels: string[]) => ({question, options:labels.map(label => ({label}))});
  await chat({t:"event",session:"cards",kind:"question",text:JSON.stringify({id:"q",questions:[q("A",["Yes","No"]),q("B",["Yes","No"]),q("C",["Hello, world","Hello"]) ]})});
  await chat({t:"event",session:"cards",kind:"answer",text:JSON.stringify({id:"q",answers:{A:"Yes",B:"No",C:"Hello, world"}})});
  await expect.poll(() => [...document.querySelectorAll(".qcard [aria-checked]")].map(x=>x.getAttribute("aria-checked"))).toEqual(["true","false","false","true","true","false"]);
});

test("single-question custom answer has a submit button", async () => {
  await list(conv("custom")); useC2.getState().open("custom"); await show(<Chat/>);
  await chat({t:"event",session:"custom",kind:"question",text:JSON.stringify({id:"q",questions:[{question:"D",options:[{label:"Known"}]}]})});
  await userEvent.fill(page.getByPlaceholder("其他回答（可选）"),"custom");
  await userEvent.click(page.getByRole("button",{name:"提交",exact:true}));
  await expect.poll(() => got("chat_answer").at(-1)?.answer).toEqual({answers:{D:"custom"}});
});
