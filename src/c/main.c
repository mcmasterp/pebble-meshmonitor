#include "comm.h"
#include "ui.h"

int main(void) {
  comm_init();
  home_push();
  app_event_loop();
  comm_deinit();
}
