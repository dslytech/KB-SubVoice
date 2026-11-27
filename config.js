// A TV automatikusan megkeresi a telefont a sajat halozatan. A SUBNET-et a telepito tolti ki (pl. "192.168.1."), ha ures, a TV a sajat IP-jebol szamolja.
// Ha inkabb kezzel adnad meg a telefon IP-jet, ird a READER_IP-be (a telefon IP-je), akkor nem keres.
window.CONFIG = {
  READER_IP: "",
  SUBNET: "",
  PORT: 8765,
  POLL_MS: 250
};
