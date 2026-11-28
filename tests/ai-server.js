import http from "node:http";

// 仅供测试：在本机返回可控的 AI 响应，不使用真实密钥或模型额度。
export async function startJudgeStub() {
  const calls = [];
  let respond = () => ({ verdict: "correct", reason: "测试评阅：满足要求" });
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);
    const input = JSON.parse(request.messages[1].content);
    calls.push({ request, input });
    const result = await respond(input);
    if (result.httpError) {
      res.writeHead(result.httpError);
      res.end("{}");
      return;
    }
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify(result) } }],
      }),
    );
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.on("listening", resolve));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    calls,
    setResponse(fn) {
      respond = fn;
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
