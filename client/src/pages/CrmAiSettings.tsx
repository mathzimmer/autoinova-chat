import StockAiSettings from "./StockAiSettings";

/**
 * Tela enxuta de Estoque para IA.
 * Os antigos blocos decorativos de ai_crm_config (timelineLogging, stockRules,
 * temperatureMap e autoTags do legado V1) foram removidos para evitar confusão.
 */
export default function CrmAiSettings() {
  return <StockAiSettings />;
}
