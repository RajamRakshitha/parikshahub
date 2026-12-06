import express from "express";

const app = express();
app.use(express.json());

app.get("/health", (_request, response) => {
  response.status(200).json({
    service: process.env.SERVICE_NAME ?? "results-service",
    status: "ok"
  });
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => {
  console.log(`${process.env.SERVICE_NAME ?? "service"} listening on port ${port}`);
});
